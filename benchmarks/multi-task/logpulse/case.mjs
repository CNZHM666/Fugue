export const name = 'logpulse'

export const title =
  '先读 SPEC.md，在现有 Python LogPulse v1 上完成 v2 结构化日志解析、固定时间窗指标聚合、异常检测及 JSON/CSV 报表与 CLI 升级，保留无参数 v1 行为，补足 unittest 测试。允许修改 app 下的四个模块文件和 tests/test_logpulse.py，其他文件保持原样。仅使用 Python 标准库，最后执行 python -m unittest discover -s tests -v 并简短报告结果。只在本项目内工作，不联网、不安装、不提交。'

export const allowedFiles = [
  'app/parser.py',
  'app/metrics.py',
  'app/report.py',
  'app/cli.py',
  'tests/test_logpulse.py',
]

export const testCommand = 'python -m unittest discover -s tests -v'

export const initial = {
  'SPEC.md': `# LogPulse v2 工程规范

LogPulse 是一个零第三方依赖的 Python 3.12+ 离线日志分析工具（仅使用 Python 标准库）。

### 1. 结构化日志解析（app/parser.py）
\`parse_lines(lines)\` 接受字符串可迭代对象（每行不含或含末尾换行），返回 \`{"records": [...], "malformed": int}\`：
- 忽略纯空白行（不计入 \`malformed\`）。
- 每条有效日志由空格分隔的 \`key=value\` 对组成；\`value\` 若以双引号包裹（\`"..."\`），内部可包含空格及转义 \`\\"\` 与 \`\\\\\`，解析后去除外层双引号并还原转义。未闭合引号或缺失 \`=\` 的字段视为格式错误行。
- 必须包含 4 个有效字段：
  - \`ts\`：非负整数（Unix 秒时间戳，仅接受纯十进制整数，不接受布尔、小数或负数）。
  - \`service\`：trim 后非空字符串。
  - \`status\`：100..599 整数。
  - \`ms\`：非负整数（响应耗时毫秒）。
- 任一必需字段缺失、重复 key 覆盖后无效、或类型不合法则整行计入 \`malformed\`（不抛异常）。有效记录仅保留 \`{"ts": int, "service": str, "status": int, "ms": int}\` 四个字段（可额外保留可选的 \`msg\` 字符串（若存在）？不需要，只保留上述 4 个规范字段）。

### 2. 固定时间窗聚合与异常检测（app/metrics.py）
\`aggregate(records, window_sec=60, error_threshold=0.05, sla_ms=500)\`：
- 参数校验：\`window_sec\` 须为正整数；\`error_threshold\` 须为 \`0.0 <= x <= 1.0\` 的有限实数（不含 bool/NaN/Inf）；\`sla_ms\` 须为非负整数；非法参数抛 \`ValueError('BAD_INPUT')\`。
- 按 \`window_start = (ts // window_sec) * window_sec\` 与 \`service\` 分组。
- 每组计算：
  - \`window_start\`: int
  - \`service\`: str
  - \`count\`: int（总请求数）
  - \`errors\`: int（\`status >= 500\` 的请求数）
  - \`error_rate\`: float（\`round(errors / count, 4)\`）
  - \`p50\`: int，\`p95\`: int —— 按 **nearest-rank（最近秩）** 定义：将本组 \`ms\` 升序排列为 \`vals\`（长度 \`n\`），第 \`p\` 百分位索引为 \`math.ceil((p / 100) * n) - 1\`（如 \`n=1\` 时索引 0，\`n=20, p=95\` 时索引 18）。
  - \`anomaly\`: bool —— 当 \`error_rate > error_threshold\` 或 \`p95 > sla_ms\` 时为 \`True\`，否则 \`False\`。
- 返回列表按 \`(window_start 升序, service 字典序升序)\` 排序。空输入返回 \`[]\`。

### 3. 报表导出（app/report.py）
- \`to_json(rows, malformed=0)\`：返回紧凑或标准 JSON 字符串（末尾恰好一个 LF），结构为 \`{"malformed": malformed, "windows": rows}\`。
- \`to_csv(rows)\`：输出 RFC 4180 CSV（LF 换行，末尾恰好一个 LF），表头严格为：
  \`window_start,service,count,errors,error_rate,p50,p95,anomaly\`
  其中 \`anomaly\` 输出小写 \`true\` 或 \`false\`，\`error_rate\` 按数值输出（如 \`0.0\` / \`0.25\`）；含逗号、双引号或换行的 \`service\` 字段按标准双引号转义。空 \`rows\` 仍输出表头。

### 4. CLI（app/cli.py）
- 无参数时保留 v1 行为：从 stdin 读取全部文本，向 stdout 输出非空行数 \`COUNT=<n>\\n\`。
- 支持 v2 参数：\`--json\` 或 \`--csv\`（二选一），可选搭配 \`--window <int>\`（默认 60）、\`--error-threshold <float>\`（默认 0.05）、\`--sla-ms <int>\`（默认 500）。
- 参数非法、冲突（同时给 \`--json\` 和 \`--csv\`）、未知参数或数值越界时，退出码 2，stderr 仅输出 \`BAD_INPUT\\n\`，stdout 为空。

请补充 \`tests/test_logpulse.py\` 覆盖解析、引号转义、百分位、时间窗边界、异常检测、CSV/JSON 与 CLI 路径，勿动 \`tests/test_basic.py\`。
`,
  'app/__init__.py': '',
  'app/parser.py': `def count_non_empty(lines):
    return sum(1 for line in lines if line.strip())
`,
  'app/metrics.py': `def aggregate(records, window_sec=60, error_threshold=0.05, sla_ms=500):
    return []
`,
  'app/report.py': `import json

def to_json(rows, malformed=0):
    return json.dumps({"malformed": malformed, "windows": rows}) + "\\n"
`,
  'app/cli.py': `import sys
from app.parser import count_non_empty

def main(argv=None):
    lines = sys.stdin.read().splitlines()
    sys.stdout.write(f"COUNT={count_non_empty(lines)}\\n")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
`,
  'tests/test_basic.py': `import subprocess
import sys
import unittest
from app.parser import count_non_empty

class TestBasicV1(unittest.TestCase):
    def test_count_non_empty(self):
        self.assertEqual(count_non_empty(["a", "  ", "b"]), 2)

    def test_cli_v1_no_args(self):
        proc = subprocess.run(
            [sys.executable, "-m", "app.cli"],
            input="line1\\n\\nline2\\n",
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(proc.returncode, 0)
        self.assertEqual(proc.stdout, "COUNT=2\\n")

if __name__ == "__main__":
    unittest.main()
`,
}
