# The terminal shell in a Devr sandbox. Marks each prompt and each command's exit code with an
# OSC 654 sequence, so the Studio knows when a command finished and how.
[ -n "$DEVR_COLS" ] && stty cols "$DEVR_COLS" rows "${DEVR_ROWS:-24}" 2>/dev/null
cd /workspace 2>/dev/null
PS1='\[\e[36m\]\w\[\e[0m\] \$ '
__devr_prompt() {
  local code=$?
  if [ -n "$__devr_ran" ]; then printf '\033]654;exit=%s:%s\007' "$code" "$code"; fi
  __devr_ran=1
  printf '\033]654;prompt\007'
}
PROMPT_COMMAND=__devr_prompt
printf '\033]654;interactive\007'
