# Tabby Plus command blocks: marks prompts, commands and exit statuses with OSC 133.
# Add to the end of ~/.bashrc. Needs bash 4.4 or newer for exit statuses (older: prompts only).
# Only the exit status is sent; nothing is evaluated; PROMPT_COMMAND, PS1 and PS0 are kept.
if [[ $- == *i* ]]; then
    if [[ -n ${TMUX-} ]]; then
        __tabby_blocks_pre='\033Ptmux;\033\033]133;'
        __tabby_blocks_post='\007\033\\'
    else
        __tabby_blocks_pre='\033]133;'
        __tabby_blocks_post='\007'
    fi
    __tabby_blocks_precmd() {
        local __tabby_blocks_status=$?
        printf "${__tabby_blocks_pre}D;%d${__tabby_blocks_post}" "$__tabby_blocks_status"
        return "$__tabby_blocks_status"
    }
    __tabby_blocks_prompt() {
        local __tabby_blocks_status=$?
        if [[ $PS1 != *'133;A'* ]]; then
            PS1="\[${__tabby_blocks_pre}A${__tabby_blocks_post}\]${PS1}\[${__tabby_blocks_pre}B${__tabby_blocks_post}\]"
        fi
        if [[ ${PS0-} != *'133;C'* ]]; then
            PS0="${__tabby_blocks_pre}C${__tabby_blocks_post}${PS0-}"
        fi
        return "$__tabby_blocks_status"
    }
    # Installed only if the hooks are not there: loading this twice changes nothing, and loading
    # it again after ~/.bashrc has reset PROMPT_COMMAND puts them back
    if [[ ${PROMPT_COMMAND[*]-} != *__tabby_blocks_precmd* ]]; then
        if [[ $(declare -p PROMPT_COMMAND 2>/dev/null) == 'declare -a'* ]]; then
            PROMPT_COMMAND=(__tabby_blocks_precmd "${PROMPT_COMMAND[@]}" __tabby_blocks_prompt)
        else
            PROMPT_COMMAND="__tabby_blocks_precmd${PROMPT_COMMAND:+$'\n'${PROMPT_COMMAND}}"$'\n''__tabby_blocks_prompt'
        fi
    fi
fi
