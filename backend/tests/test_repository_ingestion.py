import shutil
import subprocess
from pathlib import Path

import pytest

from backend.app.agents import repo_agent
from backend.app.agents.repo_agent import RepoAgent, RepositoryFetchError


URL = "https://github.com/example/project"


@pytest.mark.asyncio
async def test_invalid_ref_does_not_fall_back_to_the_default_branch(monkeypatch):
    commands = []

    async def missing_branch(cmd, **limits):
        commands.append(cmd)
        return subprocess.CompletedProcess(cmd, 128, "", "fatal: Remote branch missing not found")

    monkeypatch.setattr(repo_agent, "asyncio_subprocess", missing_branch)
    with pytest.raises(RepositoryFetchError) as failure:
        await RepoAgent().run("test", URL, "missing")

    assert failure.value.code == "ref_not_found"
    assert len(commands) == 1
    assert commands[0][5:-1] == ["--branch", "missing", "--", URL]
    assert not Path(commands[0][-1]).exists()


@pytest.mark.asyncio
async def test_commit_checkout_fetches_the_exact_sha(monkeypatch):
    sha = "a" * 40
    commands = []

    async def git(cmd, **limits):
        commands.append(cmd[3:])
        if cmd[3] == "checkout":
            (Path(cmd[2]) / "main.py").write_text("version = 1\n", encoding="utf-8")
        if cmd[3] == "ls-tree":
            return subprocess.CompletedProcess(cmd, 0, "100644 blob abc 12\tmain.py\0", "")
        return subprocess.CompletedProcess(cmd, 0, f"{sha}\n", "")

    monkeypatch.setattr(repo_agent, "asyncio_subprocess", git)
    agent = RepoAgent()
    checkout, manifest = await agent.run("test", URL, sha)
    try:
        assert await agent.resolve_commit(checkout) == sha
        assert manifest.file_list == ["main.py"]
        assert commands == [
            ["init", "--quiet"],
            ["fetch", "--depth", "1", "--", URL, sha],
            ["ls-tree", "-r", "-l", "-z", "FETCH_HEAD"],
            ["checkout", "--detach", "FETCH_HEAD"],
            ["rev-parse", "HEAD"],
        ]
    finally:
        shutil.rmtree(checkout, ignore_errors=True)
