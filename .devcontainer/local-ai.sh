#!/bin/sh
set -eu
export OLLAMA_HOST=127.0.0.1:11434
export OLLAMA_MODELS=/home/vscode/.ollama/models
export OLLAMA_NO_CLOUD=1
export OLLAMA_CONTEXT_LENGTH=4096
export OLLAMA_NUM_PARALLEL=1
export OLLAMA_MAX_LOADED_MODELS=1
export OLLAMA_KEEP_ALIVE=2m

case "${1:-}" in
  serve) exec ollama serve ;;
  pull) exec ollama pull qwen2.5-coder:1.5b ;;
  chat) exec ollama run qwen2.5-coder:1.5b ;;
  health) exec curl --fail --silent --show-error --noproxy '*' http://127.0.0.1:11434/api/tags ;;
  *) echo "Usage: sh .devcontainer/local-ai.sh {serve|pull|chat|health}" >&2; exit 2 ;;
esac
