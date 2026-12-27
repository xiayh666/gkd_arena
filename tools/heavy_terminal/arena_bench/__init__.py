"""Local Heavy terminal. Importing it never creates a listener."""
from .local import supervised_bench

__all__ = ["supervised_bench"]
