# Read by every command's login shell (sh -lc), which would otherwise reset PATH.
# The project's Python environment comes first, also before it exists: pip creates it.
export PATH="/workspace/.venv/bin:$PATH"
