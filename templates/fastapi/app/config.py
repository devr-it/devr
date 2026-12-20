from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    """Settings from environment variables (and a local .env file)."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Postgres in every deployed environment. Unset: a local SQLite file for quick local runs.
    database_url: str = "sqlite:///./app.db"
    cors_origins: str = ""
    # false closes sign-up once the first account (the admin) exists.
    allow_signup: bool = True
    # Devr sets DEVR_ENV ("production" or "dev") on each Railway environment.
    # Elsewhere NODE_ENV=production marks production.
    devr_env: str = ""
    node_env: str = ""

    @property
    def production(self) -> bool:
        """The live app on its own site. The dev environment serves the preview, which runs in a cross-site frame."""
        return (self.devr_env or self.node_env).strip().lower() == "production"

    @property
    def sqlalchemy_url(self) -> str:
        url = self.database_url or "sqlite:///./app.db"
        # Railway and most hosts hand out postgres:// or postgresql:// URLs; use the psycopg 3 driver.
        for prefix in ("postgres://", "postgresql://"):
            if url.startswith(prefix):
                return "postgresql+psycopg://" + url[len(prefix):]
        return url


@lru_cache
def get_settings() -> Settings:
    return Settings()
