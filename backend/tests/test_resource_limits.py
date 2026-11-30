import subprocess
import sys

import networkx as nx
import pytest

from backend.app.agents import repo_agent
from backend.app.agents.ast_agent import AstAgent
from backend.app.agents.graph_agent import GraphAgent
from backend.app.agents.repo_agent import RepoAgent
from backend.app.domain.utils import AnalysisLimitError
from backend.app.services.risk_service import RiskService


@pytest.mark.asyncio
@pytest.mark.parametrize(("kwargs", "entries", "expected"), [
    ({"max_size_mb": 1}, "100644 blob abc 1048577\thuge.bin\0", "repo_size_limit"),
    ({"max_files": 1}, "100644 blob abc 1\ta.py\0" "100644 blob def 1\tb.py\0", "repo_file_limit"),
    ({"max_python_file_bytes": 8}, "100644 blob abc 9\ta.py\0", "python_file_limit"),
    ({"max_python_total_bytes": 8}, "100644 blob abc 5\ta.py\0" "100644 blob def 5\tb.py\0", "python_total_limit"),
])
async def test_rejects_repo_tree_before_checkout(monkeypatch, kwargs, entries, expected):
    async def git(cmd, **limits):
        if cmd[1] == "clone":
            assert "--no-checkout" in cmd
            return subprocess.CompletedProcess(cmd, 0, "", "")
        assert cmd[3] == "ls-tree", "Oversized tree reached checkout"
        return subprocess.CompletedProcess(cmd, 0, entries, "")

    monkeypatch.setattr(repo_agent, "asyncio_subprocess", git)
    with pytest.raises(AnalysisLimitError) as failure:
        await RepoAgent(**kwargs).run("test", "https://github.com/example/project", "main")
    assert failure.value.code == expected


@pytest.mark.asyncio
async def test_git_runner_limits_elapsed_time_and_disk(tmp_path):
    with pytest.raises(subprocess.TimeoutExpired):
        await repo_agent.asyncio_subprocess([sys.executable, "-B", "-c", "import time; time.sleep(5)"],
                                            timeout=0.5)
    output = tmp_path / "pack"
    with pytest.raises(AnalysisLimitError) as failure:
        await repo_agent.asyncio_subprocess(
            [sys.executable, "-B", "-c", "from pathlib import Path; import sys; Path(sys.argv[1]).write_bytes(b'x'*1025)",
             str(output)], checkout=tmp_path, checkout_limit=1024,
        )
    assert failure.value.code == "repo_size_limit"


def test_parser_checks_all_file_budgets_before_parsing(tmp_path, monkeypatch):
    for filename in ("a.py", "b.py"):
        (tmp_path / filename).write_bytes(b"x = 1\n")
    agent = AstAgent(max_file_bytes=6, max_total_bytes=11)

    def unexpected_parse(*args):
        pytest.fail("Parser ran before validating the whole source set")

    monkeypatch.setattr(agent, "parse_file", unexpected_parse)
    with pytest.raises(AnalysisLimitError) as aggregate:
        agent.run(tmp_path, ["a.py", "b.py"])
    assert aggregate.value.code == "python_total_limit"
    (tmp_path / "b.py").write_bytes(b"x = 10\n")
    with pytest.raises(AnalysisLimitError) as single:
        agent.run(tmp_path, ["a.py", "b.py"])
    assert single.value.code == "python_file_limit"


def test_graph_at_node_and_edge_boundary_uses_cheaper_layout(tmp_path, monkeypatch):
    source = "".join(f"def f{i}():\n    return f{i - 1}()\n" if i else "def f0():\n    return 0\n"
                     for i in range(600))
    (tmp_path / "boundary.py").write_bytes(source.encode())
    ast_data = AstAgent(max_file_bytes=len(source), max_total_bytes=len(source)).run(tmp_path, ["boundary.py"])

    def unexpected_spring(*args, **kwargs):
        pytest.fail("Spring layout ran on a graph above the threshold")

    monkeypatch.setattr(nx, "spring_layout", unexpected_spring)
    result = GraphAgent(max_nodes=600, max_edges=599).build_call_graph(ast_data, tmp_path)
    assert (len(result["nodes"]), len(result["edges"])) == (600, 599)
    with pytest.raises(AnalysisLimitError) as nodes:
        GraphAgent(max_nodes=599).build_call_graph(ast_data, tmp_path)
    assert nodes.value.code == "graph_node_limit"
    with pytest.raises(AnalysisLimitError) as edges:
        GraphAgent(max_edges=598).build_call_graph(ast_data, tmp_path)
    assert edges.value.code == "graph_edge_limit"


def test_cycle_findings_are_capped_per_component(monkeypatch):
    def unexpected_enumeration(*args, **kwargs):
        pytest.fail("Exhaustive cycle enumeration was used")

    monkeypatch.setattr(nx, "simple_cycles", unexpected_enumeration)
    components = [["a", "b", "c"], ["d", "e"], ["f", "g"]]
    graph = {
        "nodes": [{"id": n} for component in components for n in component],
        "edges": [{"source": a, "target": b} for component in components for a in component for b in component if a != b],
    }
    report = RiskService(max_cycle_findings=2).analyze("run", {"modules": {}}, graph)
    assert len([finding for finding in report.findings if finding.type == "Circular dependency"]) == 2
