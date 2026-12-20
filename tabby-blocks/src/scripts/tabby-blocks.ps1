# Tabby Plus command blocks: marks prompts, commands and exit statuses with OSC 133.
# Add to the end of your PowerShell profile (notepad $PROFILE). Works in Windows PowerShell 5.1 and PowerShell 7.
# Only the exit status is sent; nothing is evaluated; the existing prompt function is kept and called.
if (-not (Test-Path variable:global:__TabbyBlocks)) {
    $global:__TabbyBlocks = @{
        Prompt = $null
        ReadLine = $null
        Ran = $false
        Pre = "$([char]27)]133;"
        Post = "$([char]7)"
    }
    if ($env:TMUX) {
        $global:__TabbyBlocks.Pre = "$([char]27)Ptmux;$([char]27)$([char]27)]133;"
        $global:__TabbyBlocks.Post = "$([char]7)$([char]27)\"
    }
}
# Wrapped only if not wrapped yet: loading this twice changes nothing, and loading it again
# after the profile has defined prompt anew wraps the new one
if ("$function:prompt" -notmatch '__TabbyBlocks') {
    $global:__TabbyBlocks.Prompt = $function:prompt
    function global:prompt {
        $ok = $?
        $code = $global:LASTEXITCODE
        $state = $global:__TabbyBlocks
        $marks = ''
        if ($state.Ran) {
            $state.Ran = $false
            $status = 0
            if (-not $ok) {
                $status = 1
                if ($code -is [int] -and $code -ne 0) { $status = $code }
            }
            $marks = $state.Pre + 'D;' + $status + $state.Post
        }
        [Console]::Write($marks + $state.Pre + 'A' + $state.Post)
        $text = ''
        if ($state.Prompt) { $text = -join (& $state.Prompt) }
        $global:LASTEXITCODE = $code
        $text + $state.Pre + 'B' + $state.Post
    }
}
if ((Test-Path function:PSConsoleHostReadLine) -and "$function:PSConsoleHostReadLine" -notmatch '__TabbyBlocks') {
    $global:__TabbyBlocks.ReadLine = $function:PSConsoleHostReadLine
    function global:PSConsoleHostReadLine {
        $state = $global:__TabbyBlocks
        $line = $state.ReadLine.Invoke()
        if ("$line".Trim()) {
            $state.Ran = $true
            [Console]::Write($state.Pre + 'C' + $state.Post)
        }
        $line
    }
}
