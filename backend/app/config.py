from pathlib import Path
from urllib.parse import urlsplit

from pydantic import PositiveInt, field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

# backend directory
BASE_DIR = Path(__file__).resolve().parent.parent


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        env_file=BASE_DIR / ".env",
        env_file_encoding="utf-8",
        extra="ignore",
    )

    DATABASE_URL: str
    CORS_ORIGINS: list[str] = ["http://localhost:3000", "http://127.0.0.1:3000"]
    ANALYSIS_RATE_LIMIT: PositiveInt = 6
    ANALYSIS_RATE_WINDOW_SECONDS: PositiveInt = 600

    @field_validator("CORS_ORIGINS")
    @classmethod
    def enforce_explicit_origins(cls, origins: list[str]) -> list[str]:
        for origin in origins:
            parsed = urlsplit(origin)
            if (
                parsed.scheme not in ("http", "https") or not parsed.hostname
                or parsed.username is not None or parsed.password is not None
                or parsed.path or any(char in origin for char in "?#*\\")
                or any(char.isspace() or ord(char) < 32 or ord(char) == 127 for char in origin)
                or origin != f"{parsed.scheme}://{parsed.netloc}"
            ):
                raise ValueError("CORS_ORIGINS must contain exact HTTP(S) origins without paths.")
            _ = parsed.port
        return origins

    # Cache directory for optional semantic indexes. Static reports live in the database.
    ANALYSIS_DIR: Path = Path(__file__).resolve().parent.parent.parent / "analysis"

    SEMANTIC_ENABLED: bool = False
    GROQ_ENABLED: bool = False
    GROQ_API_KEY: str = ""
    GROQ_MODEL: str = "llama-3.3-70b-versatile"
    EMBEDDING_MODEL: str = "sentence-transformers/paraphrase-MiniLM-L3-v2"

    # Constraints
    MAX_REPO_SIZE_MB: PositiveInt = 32
    MAX_FILE_COUNT: PositiveInt = 1000
    CLONE_TIMEOUT_SECONDS: PositiveInt = 45
    MAX_PYTHON_FILE_BYTES: PositiveInt = 256 * 1024
    MAX_PYTHON_TOTAL_BYTES: PositiveInt = 2 * 1024 * 1024
    MAX_AST_SYMBOLS: PositiveInt = 5000
    MAX_GRAPH_NODES: PositiveInt = 600
    MAX_GRAPH_EDGES: PositiveInt = 4000
    MAX_SPRING_LAYOUT_NODES: PositiveInt = 200
    MAX_CYCLE_FINDINGS: PositiveInt = 20


# Create singleton settings object
settings = Settings()
