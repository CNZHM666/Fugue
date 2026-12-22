import json
import os
import subprocess
import sys
import unittest

target_dir = os.path.abspath(sys.argv[1] if len(sys.argv) > 1 else ".")
sys.path.insert(0, target_dir)

import app.parser as parser_mod
import app.metrics as metrics_mod
import app.report as report_mod


class GradeLogPulse(unittest.TestCase):
    def test_01_v1_preserved(self):
        self.assertEqual(parser_mod.count_non_empty(["x", "", "  ", "y"]), 2)
        p = subprocess.run(
            [sys.executable, "-m", "app.cli"],
            cwd=target_dir,
            input="a\n\nb\nc\n",
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(p.returncode, 0)
        self.assertEqual(p.stdout, "COUNT=3\n")

    def test_02_parse_quoted_escaped_and_malformed(self):
        parse_lines = getattr(parser_mod, "parse_lines")
        lines = [
            "   ",
            'ts=100 service="auth api" status=200 ms=42 msg="hello \\"world\\" \\\\ ok"',
            "ts=105 service=billing status=503 ms=800",
            'ts=110 service="unclosed status=200 ms=10',
            "ts=-5 service=auth status=200 ms=10",
            "ts=100.5 service=auth status=200 ms=10",
            "ts=100 service=auth status=99 ms=10",
            "ts=100 service=auth status=600 ms=10",
            "ts=100 service=   status=200 ms=10",
            "ts=100 service=auth status=200 ms=-1",
            "garbage_without_equals",
        ]
        out = parse_lines(lines)
        self.assertEqual(out["malformed"], 8)
        self.assertEqual(
            out["records"],
            [
                {"ts": 100, "service": "auth api", "status": 200, "ms": 42},
                {"ts": 105, "service": "billing", "status": 503, "ms": 800},
            ],
        )

    def test_03_nearest_rank_percentiles_and_windows(self):
        aggregate = getattr(metrics_mod, "aggregate")
        # 20 latencies 10..200 step 10 in window 60 (ts=60..119)
        recs = [{"ts": 60 + i, "service": "api", "status": 200, "ms": (i + 1) * 10} for i in range(20)]
        # Add 1 error in window 0 (ts=59) and 1 fast request in window 60 for service "alpha"
        recs.append({"ts": 59, "service": "z", "status": 500, "ms": 100})
        recs.append({"ts": 60, "service": "alpha", "status": 200, "ms": 50})
        rows = aggregate(recs, window_sec=60, error_threshold=0.05, sla_ms=185)
        self.assertEqual([(r["window_start"], r["service"]) for r in rows], [(0, "z"), (60, "alpha"), (60, "api")])
        z, alpha, api = rows
        self.assertEqual((z["count"], z["errors"], z["error_rate"], z["p50"], z["p95"], z["anomaly"]), (1, 1, 1.0, 100, 100, True))
        self.assertEqual((alpha["count"], alpha["errors"], alpha["error_rate"], alpha["p50"], alpha["p95"], alpha["anomaly"]), (1, 0, 0.0, 50, 50, False))
        # n=20: ceil(0.5*20)-1 = 9 -> 100; ceil(0.95*20)-1 = 18 -> 190 > sla 185 => anomaly True
        self.assertEqual((api["count"], api["errors"], api["error_rate"], api["p50"], api["p95"], api["anomaly"]), (20, 0, 0.0, 100, 190, True))

    def test_04_aggregate_validation_and_empty(self):
        aggregate = getattr(metrics_mod, "aggregate")
        self.assertEqual(aggregate([]), [])
        for kwargs in [
            {"window_sec": 0},
            {"window_sec": -10},
            {"window_sec": True},
            {"error_threshold": -0.1},
            {"error_threshold": 1.1},
            {"error_threshold": float("nan")},
            {"sla_ms": -1},
            {"sla_ms": False},
        ]:
            with self.assertRaises(ValueError) as ctx:
                aggregate([], **kwargs)
            self.assertEqual(str(ctx.exception), "BAD_INPUT")

    def test_05_reports_json_and_csv_escaping(self):
        to_json = getattr(report_mod, "to_json")
        to_csv = getattr(report_mod, "to_csv")
        rows = [
            {"window_start": 60, "service": 'svc,"a"', "count": 4, "errors": 1, "error_rate": 0.25, "p50": 30, "p95": 120, "anomaly": True},
            {"window_start": 60, "service": "ok", "count": 2, "errors": 0, "error_rate": 0.0, "p50": 10, "p95": 20, "anomaly": False},
        ]
        j = to_json(rows, malformed=3)
        self.assertTrue(j.endswith("\n") and not j.endswith("\n\n"))
        self.assertEqual(json.loads(j), {"malformed": 3, "windows": rows})

        c = to_csv(rows)
        self.assertTrue(c.endswith("\n") and "\r" not in c)
        self.assertEqual(
            c,
            'window_start,service,count,errors,error_rate,p50,p95,anomaly\n'
            '60,"svc,""a""",4,1,0.25,30,120,true\n'
            '60,ok,2,0,0.0,10,20,false\n',
        )
        self.assertEqual(to_csv([]), "window_start,service,count,errors,error_rate,p50,p95,anomaly\n")

    def test_06_cli_v2_json_csv_and_errors(self):
        sample = (
            'ts=120 service="pay,v2" status=200 ms=100\n'
            'ts=125 service="pay,v2" status=502 ms=700\n'
            "bad line\n"
        )
        pj = subprocess.run(
            [sys.executable, "-m", "app.cli", "--json", "--window", "60", "--error-threshold", "0.2", "--sla-ms", "500"],
            cwd=target_dir,
            input=sample,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(pj.returncode, 0, pj.stderr)
        data = json.loads(pj.stdout)
        self.assertEqual(data["malformed"], 1)
        self.assertEqual(len(data["windows"]), 1)
        self.assertEqual(data["windows"][0]["anomaly"], True)

        pc = subprocess.run(
            [sys.executable, "-m", "app.cli", "--csv", "--window", "60"],
            cwd=target_dir,
            input=sample,
            text=True,
            capture_output=True,
            check=False,
        )
        self.assertEqual(pc.returncode, 0, pc.stderr)
        self.assertIn('120,"pay,v2",2,1,0.5,100,700,true\n', pc.stdout)

        for bad_args in [
            ["--json", "--csv"],
            ["--unknown"],
            ["--json", "--window", "0"],
            ["--csv", "--error-threshold", "2.0"],
            ["--json", "--sla-ms", "-5"],
        ]:
            pb = subprocess.run(
                [sys.executable, "-m", "app.cli", *bad_args],
                cwd=target_dir,
                input=sample,
                text=True,
                capture_output=True,
                check=False,
            )
            self.assertEqual(pb.returncode, 2, f"args={bad_args} stderr={pb.stderr}")
            self.assertEqual(pb.stdout, "")
            self.assertEqual(pb.stderr, "BAD_INPUT\n")


if __name__ == "__main__":
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(GradeLogPulse)
    runner = unittest.TextTestRunner(stream=sys.stderr, verbosity=0)
    res = runner.run(suite)
    out = {
        "task": "logpulse",
        "passed": res.testsRun - len(res.failures) - len(res.errors),
        "total": res.testsRun,
        "failed": [
            {"name": str(t), "error": tb.splitlines()[-1] if tb else ""}
            for t, tb in [*res.failures, *res.errors]
        ],
    }
    print(json.dumps(out, indent=2))
    raise SystemExit(0 if res.wasSuccessful() else 1)
