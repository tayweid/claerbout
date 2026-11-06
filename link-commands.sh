#!/bin/bash
# Put an app's commands on PATH (README.md, Commands): a link to each script
# in <App.app>/Contents/Resources/bin in a folder on PATH the user can
# write. The folder is the one holding the link from an earlier install,
# else the first of /usr/local/bin, /opt/homebrew/bin and ~/.local/bin that
# is on PATH and writable, else ~/.local/bin, made, and the user is told to
# add it to PATH. A file of the same name that is not a link is left alone
# and said. Run by the install line once the app is in place, and by
# package.mjs --install; an app with no commands is nothing to do.
#
#   link-commands.sh <App.app>
#
# CLAERBOUT_BIN names the folder instead (for a test, or a user's choice).
set -euo pipefail

app="${1:?usage: link-commands.sh <App.app>}"
name="$(basename "$app" .app)"
bin="$app/Contents/Resources/bin"
[ -d "$bin" ] || exit 0

on_path() { case ":$PATH:" in *":$1:"*) return 0 ;; *) return 1 ;; esac; }

choose() {
    if [ -n "${CLAERBOUT_BIN:-}" ]; then
        echo "$CLAERBOUT_BIN"
        return
    fi
    local dir script
    for dir in /usr/local/bin /opt/homebrew/bin "$HOME/.local/bin"; do
        for script in "$bin"/*; do
            if [ -L "$dir/$(basename "$script")" ] && [ "$(readlink "$dir/$(basename "$script")")" = "$script" ]; then
                echo "$dir"
                return
            fi
        done
    done
    for dir in /usr/local/bin /opt/homebrew/bin "$HOME/.local/bin"; do
        if on_path "$dir" && [ -d "$dir" ] && [ -w "$dir" ]; then
            echo "$dir"
            return
        fi
    done
    echo "$HOME/.local/bin"
}

dir="$(choose)"
mkdir -p "$dir"
for script in "$bin"/*; do
    [ -f "$script" ] || continue
    command="$(basename "$script")"
    if [ -e "$dir/$command" ] && [ ! -L "$dir/$command" ]; then
        echo "$name: there is already a $command at $dir/$command that is not a link; left alone. The command is $script." >&2
        continue
    fi
    ln -sf "$script" "$dir/$command"
    echo "$name: the $command command is $dir/$command"
done
if ! on_path "$dir"; then
    echo "$name: $dir is not on PATH; add it (in ~/.zshrc: export PATH=\"$dir:\$PATH\")"
fi
