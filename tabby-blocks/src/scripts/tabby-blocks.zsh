# Tabby Plus command blocks: marks prompts, commands and exit statuses with OSC 133.
# Add to the end of ~/.zshrc.
# Only the exit status is sent; nothing is evaluated; existing precmd and preexec hooks are kept.
if [[ -o interactive ]]; then
    if [[ -n ${TMUX-} ]]; then
        typeset -g __tabby_blocks_pre=$'\ePtmux;\e\e]133;' __tabby_blocks_post=$'\a\e\\'
    else
        typeset -g __tabby_blocks_pre=$'\e]133;' __tabby_blocks_post=$'\a'
    fi
    __tabby_blocks_precmd() {
        local __tabby_blocks_status=$?
        builtin print -rn -- "${__tabby_blocks_pre}D;${__tabby_blocks_status}${__tabby_blocks_post}"
        return $__tabby_blocks_status
    }
    __tabby_blocks_preexec() {
        builtin print -rn -- "${__tabby_blocks_pre}C${__tabby_blocks_post}"
    }
    __tabby_blocks_prompt() {
        if [[ $PS1 != *'133;A'* ]]; then
            PS1="%{${__tabby_blocks_pre}A${__tabby_blocks_post}%}${PS1}%{${__tabby_blocks_pre}B${__tabby_blocks_post}%}"
        fi
    }
    # Installed only if the hooks are not there: loading this twice changes nothing, and loading
    # it again after ~/.zshrc has reset the hooks puts them back
    if [[ " ${precmd_functions[*]-} " != *' __tabby_blocks_precmd '* ]]; then
        precmd_functions=(__tabby_blocks_precmd ${precmd_functions[@]} __tabby_blocks_prompt)
    fi
    if [[ " ${preexec_functions[*]-} " != *' __tabby_blocks_preexec '* ]]; then
        preexec_functions+=(__tabby_blocks_preexec)
    fi
fi
