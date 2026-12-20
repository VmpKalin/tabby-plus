# Tabby Plus command blocks: marks prompts, commands and exit statuses with OSC 133.
# Add to the end of ~/.config/fish/config.fish.
# Only the exit status is sent; nothing is evaluated; the existing fish_prompt is kept and called.
if status is-interactive
    function __tabby_blocks_mark
        if set -q TMUX
            printf '\ePtmux;\e\e]133;%s\a\e\\' $argv[1]
        else
            printf '\e]133;%s\a' $argv[1]
        end
    end
    function __tabby_blocks_preexec --on-event fish_preexec
        __tabby_blocks_mark C
    end
    function __tabby_blocks_postexec --on-event fish_postexec
        __tabby_blocks_mark "D;$status"
    end
    function __tabby_blocks_prompt_start --on-event fish_prompt
        __tabby_blocks_mark A
    end
    # Wrapped only if it is not wrapped yet: loading this twice changes nothing, and loading it
    # again after config.fish has defined fish_prompt anew wraps the new one
    if functions -q fish_prompt; and not functions fish_prompt | string match -q -- '*__tabby_blocks_fish_prompt*'
        functions -e __tabby_blocks_fish_prompt
        functions -c fish_prompt __tabby_blocks_fish_prompt
        function fish_prompt
            __tabby_blocks_fish_prompt
            set -q TMUX; or __tabby_blocks_mark B
        end
    end
end
