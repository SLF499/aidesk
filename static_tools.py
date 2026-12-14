"""AIDesk static (Pyodide) code tools.

Runs inside the browser's Python runtime. Exposes JSON-string functions:
analyze, format_code, run_code, dependency_risk.
"""
from __future__ import annotations

import ast
import contextlib
import io
import json
import re

DANGEROUS_IMPORTS = {"ctypes", "multiprocessing", "socket", "subprocess", "shutil"}
DANGEROUS_RULES = {"dangerous-import", "shell-exec", "eval-exec", "pickle-loads", "shell-pattern"}
SECRET_RE = re.compile(r"(?i)(api[_-]?key|secret|token|password)\s*=\s*['\"][^'\"]{8,}['\"]")
SHELL_RE = re.compile(r"(?i)(rm\s+-rf|del\s+/s|format\s+[a-z]:|curl\s+.*\|\s*sh|wget\s+.*\|\s*sh)")


def _name(func):
    if isinstance(func, ast.Name):
        return func.id
    if isinstance(func, ast.Attribute):
        base = _name(func.value)
        return (base + "." + func.attr) if base else func.attr
    return ""


class Analyzer(ast.NodeVisitor):
    def __init__(self, code):
        self.code = code
        self.issues = []
        self.imports = set()
        self.functions = []
        self.classes = []
        self.complexity = 1

    def add(self, line, rule, title, severity, detail, suggestion=""):
        self.issues.append({"line": int(line or 0), "rule": rule, "title": title,
                            "severity": severity, "detail": detail, "suggestion": suggestion})

    def visit_Import(self, node):
        for alias in node.names:
            mod = alias.name.split(".")[0]
            self.imports.add(mod)
            if mod in DANGEROUS_IMPORTS:
                self.add(node.lineno, "dangerous-import", "高风险导入", "high",
                         "导入 %s 可能执行系统/网络操作。" % alias.name, "确认必要并限制输入。")
        self.generic_visit(node)

    def visit_ImportFrom(self, node):
        mod = (node.module or "").split(".")[0]
        if mod:
            self.imports.add(mod)
            if mod in DANGEROUS_IMPORTS:
                self.add(node.lineno, "dangerous-import", "高风险导入", "high",
                         "从 %s 导入可能执行系统/网络操作。" % mod, "确认必要并限制输入。")
        self.generic_visit(node)

    def visit_FunctionDef(self, node):
        self.functions.append(node.name)
        for default in list(node.args.defaults) + [d for d in node.args.kw_defaults if d is not None]:
            if isinstance(default, (ast.List, ast.Dict, ast.Set)):
                self.add(default.lineno or node.lineno, "mutable-default", "可变默认参数", "high",
                         "函数 %s 的默认参数是可变对象，所有调用共享同一对象。" % node.name,
                         "改成 None，并在函数体内初始化。")
        end = getattr(node, "end_lineno", node.lineno)
        if end - node.lineno > 45:
            self.add(node.lineno, "long-function", "函数过长", "medium",
                     "函数 %s 有 %d 行，职责可能过多。" % (node.name, end - node.lineno), "拆成多个小函数。")
        complexity = 1 + sum(1 for n in ast.walk(node) if isinstance(n, (ast.If, ast.For, ast.While, ast.Try, ast.ExceptHandler, ast.With, ast.BoolOp)))
        self.complexity = max(self.complexity, complexity)
        self.generic_visit(node)

    def visit_ClassDef(self, node):
        self.classes.append(node.name)
        self.generic_visit(node)

    def visit_ExceptHandler(self, node):
        if node.type is None:
            self.add(node.lineno, "bare-except", "裸 except", "high",
                     "会吞掉 KeyboardInterrupt、SystemExit 和真实错误。", "捕获具体异常，至少 except Exception as e。")
        self.generic_visit(node)

    def visit_Compare(self, node):
        for op, comp in zip(node.ops, node.comparators):
            if isinstance(op, (ast.Eq, ast.NotEq)) and isinstance(comp, ast.Constant) and comp.value is None:
                self.add(node.lineno, "eq-none", "用 == 比较 None", "medium",
                         "None 应使用 is / is not 比较。", "改成 is None / is not None。")
            if isinstance(op, (ast.Is, ast.IsNot)) and isinstance(comp, ast.Constant) and isinstance(comp.value, (str, int, float)):
                self.add(node.lineno, "is-literal", "用 is 比较字面量", "medium",
                         "身份比较对字符串/数字不稳定。", "改成 == / !=。")
        self.generic_visit(node)

    def visit_Call(self, node):
        name = _name(node.func)
        if name in ("eval", "exec"):
            self.add(node.lineno, "eval-exec", "使用了 %s" % name, "high",
                     "%s 会执行任意字符串，输入不可信时有远程代码执行风险。" % name, "改用安全解析或白名单。")
        if name in ("os.system", "os.popen") or name.startswith("subprocess."):
            self.add(node.lineno, "shell-exec", "执行系统命令", "high",
                     "调用了 %s，可能被命令注入。" % name, "避免 shell=True，使用参数列表和白名单。")
        if name == "pickle.loads":
            self.add(node.lineno, "pickle-loads", "反序列化不可信数据", "high",
                     "pickle.loads 可执行任意代码。", "改用 json 或受限格式。")
        if name == "range" and node.args:
            arg = node.args[0]
            if isinstance(arg, ast.Call) and _name(arg.func) == "len":
                self.add(node.lineno, "range-len", "range(len(...)) 反模式", "low",
                         "同时需要下标和值时，用 enumerate 更清晰。", "改成 for i, x in enumerate(items)。")
        self.generic_visit(node)


def analyze(code):
    code = code or ""
    result = {"ok": True, "syntax_ok": True, "issues": [], "imports": [], "functions": [],
              "classes": [], "metrics": {"lines": len(code.splitlines()), "characters": len(code)},
              "score": 100, "grade": "A"}
    try:
        tree = ast.parse(code)
    except SyntaxError as exc:
        result.update({"ok": False, "syntax_ok": False, "score": 0, "grade": "F", "issues": [{
            "line": exc.lineno or 0, "rule": "syntax", "title": "语法错误", "severity": "high",
            "detail": str(exc.msg), "suggestion": "先修复语法，再运行。",
        }]})
        return json.dumps(result, ensure_ascii=False)

    analyzer = Analyzer(code)
    analyzer.visit(tree)
    for imp in sorted(analyzer.imports):
        if imp not in ("os", "sys") and code.count(imp) <= 1:
            analyzer.add(1, "unused-import", "可能未使用的导入：%s" % imp, "low",
                         "导入后没有出现第二次引用。", "删除无用导入。")
    for idx, line in enumerate(code.splitlines(), 1):
        if SHELL_RE.search(line):
            analyzer.add(idx, "shell-pattern", "疑似危险 shell 命令", "high",
                         "检测到高风险命令模式。", "不要拼接用户输入到 shell。")
        if SECRET_RE.search(line):
            analyzer.add(idx, "hardcoded-secret", "疑似硬编码密钥", "high",
                         "源码里出现疑似密钥/密码。", "改用环境变量或密钥管理。")
    result["issues"] = sorted(analyzer.issues, key=lambda x: ({"high": 0, "medium": 1, "low": 2}[x["severity"]], x["line"]))
    result["imports"] = sorted(analyzer.imports)
    result["functions"] = analyzer.functions
    result["classes"] = analyzer.classes
    result["metrics"].update({"functions": len(analyzer.functions), "classes": len(analyzer.classes),
                              "complexity": analyzer.complexity})
    high = sum(1 for i in result["issues"] if i["severity"] == "high")
    medium = sum(1 for i in result["issues"] if i["severity"] == "medium")
    low = len(result["issues"]) - high - medium
    score = max(0, 100 - high * 12 - medium * 7 - low * 3)
    if analyzer.complexity > 10:
        score -= 5
    result["score"] = score
    result["grade"] = "A" if score >= 90 else "B" if score >= 75 else "C" if score >= 60 else "D"
    result["summary"] = "%d 个问题（%d 高 / %d 中 / %d 低），复杂度 %d" % (len(result["issues"]), high, medium, low, analyzer.complexity)
    return json.dumps(result, ensure_ascii=False)


def format_code(code):
    if not (code or "").strip():
        return json.dumps({"ok": False, "error": "代码为空"}, ensure_ascii=False)
    try:
        tree = ast.parse(code)
        return json.dumps({"ok": True, "code": ast.unparse(tree) + "\n", "engine": "ast.unparse",
                           "warning": "静态浏览器版未内置 black，保留语义但会丢失注释"}, ensure_ascii=False)
    except SyntaxError as exc:
        return json.dumps({"ok": False, "error": "语法错误：%s（第 %s 行）" % (exc.msg, exc.lineno)}, ensure_ascii=False)


def run_code(code):
    report = json.loads(analyze(code))
    if not report["syntax_ok"]:
        return json.dumps({"ok": False, "error": "语法错误，未运行", "analysis": report}, ensure_ascii=False)
    blocked = [i for i in report["issues"] if i["rule"] in DANGEROUS_RULES]
    if blocked:
        return json.dumps({"ok": False, "error": "静态检查发现高风险调用，已拒绝运行", "blocked": blocked,
                           "analysis": report}, ensure_ascii=False)
    out = io.StringIO()
    err = io.StringIO()
    ns = {"__name__": "__main__"}
    try:
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            exec(compile(code, "<aidesk>", "exec"), ns)
        return json.dumps({"ok": True, "exit_code": 0, "stdout": out.getvalue()[-20000:],
                           "stderr": err.getvalue()[-12000:],
                           "note": "浏览器内 Pyodide 运行；无系统/网络权限，但非容器隔离。"},
                          ensure_ascii=False)
    except Exception as exc:
        return json.dumps({"ok": False, "exit_code": 1, "stdout": out.getvalue()[-20000:],
                           "stderr": err.getvalue()[-12000:] + "\n" + str(exc),
                           "error": "%s: %s" % (type(exc).__name__, exc)}, ensure_ascii=False)


def dependency_risk(imports, requirements=""):
    if isinstance(imports, str):
        try:
            imports = json.loads(imports or "[]")
        except Exception:
            imports = []
    risky = {
        "pyyaml": ("<6.0", "旧版 PyYAML 的 load 可能执行任意对象"),
        "requests": ("<2.32", "旧版本可能存在已知漏洞"),
        "urllib3": ("<2.0", "旧版本存在已知漏洞"),
        "django": ("<4.2", "旧版本已停止安全支持"),
        "flask": ("<2.3", "旧版本已停止安全支持"),
        "pillow": ("<10.0", "旧版本存在图像解析风险"),
        "cryptography": ("<42.0", "旧版本存在已知漏洞"),
        "setuptools": ("<70.0", "旧版本存在已知问题"),
    }
    findings = []
    for name in imports or []:
        key = str(name).lower()
        if key in risky:
            version, reason = risky[key]
            findings.append({"package": name, "suggested": version, "reason": reason,
                             "severity": "high" if key in ("pickle", "eval") else "medium"})
    parsed = []
    for line in (requirements or "").splitlines():
        line = line.strip()
        if not line or line.startswith("#"):
            continue
        m = re.match(r"([A-Za-z0-9_.-]+)\s*(.*)", line)
        if m:
            parsed.append({"package": m.group(1), "spec": m.group(2).strip()})
    for item in parsed:
        key = item["package"].lower()
        if key in risky:
            findings.append({"package": item["package"], "spec": item["spec"], "suggested": risky[key][0],
                             "reason": risky[key][1], "severity": "medium"})
    return json.dumps({"ok": True, "imports": imports or [], "requirements": parsed, "findings": findings,
                       "note": "本地规则检查，不代替 pip-audit / OSV。"}, ensure_ascii=False)
