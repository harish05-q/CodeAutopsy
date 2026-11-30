import asyncio
import os
import signal
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from time import monotonic
from typing import Dict, List, Tuple
from urllib.parse import urlsplit
from pydantic import BaseModel
from backend.app.domain.utils import AnalysisLimitError


EXCLUDED_DIRS = {".git", ".github", "node_modules", "venv", ".venv", "env", "__pycache__", ".next", "dist", "build"}

class RepositoryManifest(BaseModel):
    repository_id: str
    owner: str
    name: str
    url: str
    ref: str
    frameworks: List[str]
    dependencies: List[str]
    total_files: int
    total_lines_of_code: int
    file_extensions: Dict[str, int]
    file_list: List[str] # relative paths of python files

class RepositoryFetchError(ValueError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code

class RepoAgent:
    def __init__(
        self, max_size_mb: int = 32, max_files: int = 1000, clone_timeout: int = 45,
        max_python_file_bytes: int = 256 * 1024, max_python_total_bytes: int = 2 * 1024 * 1024,
    ):
        self.max_size_mb = max_size_mb
        self.max_files = max_files
        self.clone_timeout = clone_timeout
        self.max_python_file_bytes = max_python_file_bytes
        self.max_python_total_bytes = max_python_total_bytes

    def parse_github_url(self, url: str) -> Tuple[str, str]:
        """Extract owner and repo name from github URL."""
        url = url.strip(" ")
        if len(url) > 512 or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in url):
            raise ValueError("Invalid GitHub repository URL.")
        parsed = urlsplit(url)
        if parsed.scheme != "https" or parsed.netloc.lower() != "github.com" or "?" in url or "#" in url:
            raise ValueError("Enter the HTTPS URL of a public GitHub repository.")
        path = re.fullmatch(r"/([A-Za-z0-9][A-Za-z0-9-]{0,38})/([A-Za-z0-9_.-]{1,104})/?", parsed.path)
        if path is None:
            raise ValueError("Invalid GitHub repository URL.")
        owner, repo = path.groups()
        repo = repo.removesuffix(".git")
        if not repo or repo in (".", "..") or len(repo) > 100:
            raise ValueError("Invalid GitHub repository URL.")
        return owner, repo

    def validate_ref(self, ref: str) -> str:
        ref = ref.strip(" ")
        if (
            len(ref) > 255 or ref == "@" or ref.startswith("-") or ref.endswith(".")
            or ".." in ref or "@{" in ref
            or any(char.isspace() or ord(char) < 32 or ord(char) == 127 or char in "~^:?*[\\" for char in ref)
            or (ref and any(not part or part.startswith(".") or part.endswith(".lock") for part in ref.split("/")))
        ):
            raise ValueError("Enter a valid branch, tag, or full commit SHA.")
        return ref

    async def run(self, repository_id: str, url: str, ref: str = "main") -> Tuple[Path, RepositoryManifest]:
        """
        Clones the repo to a temporary directory, analyzes its structure,
        and generates a manifest.
        """
        owner, repo_name = self.parse_github_url(url)
        url = f"https://github.com/{owner}/{repo_name}"
        ref = self.validate_ref(ref)
        temp_dir = Path(tempfile.mkdtemp(prefix=f"repo_{repository_id}_"))

        try:
            git = ["git", "-C", str(temp_dir)]
            deadline = monotonic() + self.clone_timeout
            byte_limit = self.max_size_mb * 1024 * 1024

            async def run_git(cmd, output_limit=65536, expanded=False):
                return await self._git(
                    cmd, timeout=max(0, deadline - monotonic()),
                    checkout=temp_dir, checkout_limit=byte_limit * (2 if expanded else 1),
                    output_limit=output_limit,
                )

            if re.fullmatch(r"[0-9a-fA-F]{40}", ref):
                await run_git(git + ["init", "--quiet"])
                await run_git(git + ["fetch", "--depth", "1", "--", url, ref])
                target = "FETCH_HEAD"
            else:
                cmd = ["git", "clone", "--no-checkout", "--depth", "1"]
                if ref:
                    cmd.extend(["--branch", ref])
                await run_git(cmd + ["--", url, str(temp_dir)])
                target = "HEAD"

            tree = await run_git(
                git + ["ls-tree", "-r", "-l", "-z", target],
                output_limit=max(65536, self.max_files * 2048),
            )
            tree_bytes = 0
            python_bytes = 0
            file_count = 0
            all_files = []
            for record in tree.stdout.split("\0"):
                if not record:
                    continue
                metadata, filename = record.split("\t", 1)
                mode, kind, _, size = metadata.split()
                file_count += 1
                if file_count > self.max_files:
                    raise AnalysisLimitError("repo_file_limit", "The repository exceeds the tracked file limit.")
                if kind == "blob":
                    size = int(size)
                    tree_bytes += size
                    if tree_bytes > byte_limit:
                        raise AnalysisLimitError("repo_size_limit", "The repository exceeds the checkout size limit.")
                if mode not in ("100644", "100755") or any(
                    part in EXCLUDED_DIRS for part in filename.split("/")[:-1]
                ):
                    continue
                if Path(filename).suffix.lower() == ".py":
                    if size > self.max_python_file_bytes:
                        raise AnalysisLimitError("python_file_limit", "A Python source file exceeds the per-file size limit.")
                    python_bytes += size
                    if python_bytes > self.max_python_total_bytes:
                        raise AnalysisLimitError("python_total_limit", "Python source exceeds the total size limit.")
                all_files.append(filename)

            await run_git(git + ["checkout", "--detach", target], expanded=True)

            extensions = {}
            python_files = []
            total_loc = 0
            for name in all_files:
                full_path = temp_dir / name
                ext = full_path.suffix.lower()
                if ext:
                    extensions[ext] = extensions.get(ext, 0) + 1
                if ext == ".py":
                    python_files.append(name)

            # 4. Framework and dependency detection
            frameworks = []
            dependencies = set()
            
            # Simple inspection of files
            for rel_path in python_files:
                full_path = temp_dir / rel_path
                try:
                    with open(full_path, "r", encoding="utf-8", errors="ignore") as f:
                        content = f.read(self.max_python_file_bytes + 1)
                        total_loc += content.count("\n") + bool(content and not content.endswith("\n"))
                        if "import fastapi" in content or "from fastapi" in content:
                            frameworks.append("FastAPI")
                        if "import django" in content or "from django" in content:
                            frameworks.append("Django")
                        if "import flask" in content or "from flask" in content:
                            frameworks.append("Flask")
                except Exception:
                    pass
            
            # Read requirements/dependency declarations
            requirements_txt = temp_dir / "requirements.txt"
            pyproject_toml = temp_dir / "pyproject.toml"

            if "requirements.txt" in all_files:
                try:
                    with open(requirements_txt, "r", encoding="utf-8", errors="ignore") as f:
                        for line in f.read(256 * 1024).splitlines():
                            line = line.strip()
                            if line and not line.startswith("#"):
                                # Extract dependency name
                                match = re.match(r"^([a-zA-Z0-9_\-]+)", line)
                                if match:
                                    dependencies.add(match.group(1).lower())
                except Exception:
                    pass

            if "pyproject.toml" in all_files:
                try:
                    with open(pyproject_toml, "r", encoding="utf-8", errors="ignore") as f:
                        toml_content = f.read(256 * 1024)
                        # Simple regex parsing for dependencies to avoid external toml parser in repo_agent
                        deps = re.findall(r"\"([a-zA-Z0-9_\-]+)[>=<]*.*\"", toml_content)
                        for d in deps:
                            dependencies.add(d.lower())
                except Exception:
                    pass

            frameworks = list(set(frameworks))
            if not frameworks:
                # Default to Python if no web frameworks detected
                frameworks.append("Python CLI / Core")

            manifest = RepositoryManifest(
                repository_id=repository_id,
                owner=owner,
                name=repo_name,
                url=url,
                ref=ref,
                frameworks=frameworks,
                dependencies=list(dependencies),
                total_files=len(all_files),
                total_lines_of_code=total_loc,
                file_extensions=extensions,
                file_list=python_files
            )

            return temp_dir, manifest

        except BaseException:
            if temp_dir.exists():
                shutil.rmtree(temp_dir, ignore_errors=True)
            raise

    async def resolve_commit(self, checkout: Path) -> str:
        process = await self._git(["git", "-C", str(checkout), "rev-parse", "HEAD"])
        return process.stdout.strip()

    async def _git(self, cmd: List[str], **limits) -> subprocess.CompletedProcess:
        try:
            process = await asyncio_subprocess(cmd, **limits)
        except FileNotFoundError as exc:
            raise RepositoryFetchError("git_unavailable", "Git is unavailable on the analysis server.") from exc
        except subprocess.TimeoutExpired as exc:
            raise RepositoryFetchError("clone_timeout", "Git timed out while fetching the repository.") from exc
        if process.returncode != 0:
            # Keep Git's diagnostic in the server traceback, outside the API response.
            cause = RuntimeError(process.stderr.strip()[:2000])
            if "remote branch" in process.stderr.lower():
                raise RepositoryFetchError("ref_not_found", "The requested branch or tag was not found.") from cause
            raise RepositoryFetchError("clone_failed", "Git could not retrieve the repository or ref.") from cause
        return process

def _check_checkout_size(path: Path, limit: int) -> None:
    size = 0
    for root, _, names in os.walk(path):
        for name in names:
            try:
                size += (Path(root) / name).lstat().st_size
            except FileNotFoundError:
                continue  # Git can rename temporary pack files while downloading.
            if size > limit:
                raise AnalysisLimitError("repo_size_limit", "Git exceeded the temporary checkout size budget.")


def _run_git(cmd, timeout, checkout, checkout_limit, output_limit):
    deadline = monotonic() + timeout
    with tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
        with subprocess.Popen(
            cmd, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
            start_new_session=os.name == "posix",
            env={**os.environ, "GIT_TERMINAL_PROMPT": "0", "GIT_LFS_SKIP_SMUDGE": "1"},
        ) as process:
            try:
                while True:
                    if checkout is not None:
                        _check_checkout_size(checkout, checkout_limit)
                    if (os.fstat(stdout.fileno()).st_size > output_limit
                            or os.fstat(stderr.fileno()).st_size > 65536):
                        raise AnalysisLimitError("repo_output_limit", "Git exceeded the output budget.")
                    remaining = deadline - monotonic()
                    if remaining <= 0:
                        raise subprocess.TimeoutExpired(cmd, timeout)
                    if process.poll() is not None:
                        stdout.seek(0)
                        stderr.seek(0)
                        return subprocess.CompletedProcess(
                            cmd, process.returncode, stdout.read(output_limit).decode(errors="replace"),
                            stderr.read(65536).decode(errors="replace"),
                        )
                    try:
                        process.wait(timeout=min(0.1, remaining))
                    except subprocess.TimeoutExpired:
                        continue
            except BaseException:
                if process.poll() is None:
                    if os.name == "posix":
                        try:
                            os.killpg(process.pid, signal.SIGKILL)
                        except ProcessLookupError:
                            pass
                    else:
                        process.kill()
                raise


async def asyncio_subprocess(cmd, *, timeout=15, checkout=None, checkout_limit=0, output_limit=65536):
    if timeout <= 0:
        raise subprocess.TimeoutExpired(cmd, timeout)
    return await asyncio.to_thread(_run_git, cmd, timeout, checkout, checkout_limit, output_limit)
