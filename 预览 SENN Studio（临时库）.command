#!/bin/zsh -f

fail() {
  print -ru2 -- "$1"
  if [[ -t 0 ]]; then
    read -r '?按回车键关闭。'
  fi
  exit 1
}

cd -- "${0:A:h}" || fail '无法打开项目目录，请检查文件位置与读取权限。'
print 'SENN Studio 临时预览 · 每次新建独立资料库，请勿用作正式资料。'
print '请保留此终端窗口。结束时在设置或 Mac 菜单栏选择「退出导播台」。'

# Finder may not inherit the interactive shell's Node installation.
typeset -U path
path+=("$HOME/.local/bin" /opt/homebrew/bin /usr/local/bin
       /opt/homebrew/opt/node@{24,22}/bin /usr/local/opt/node@{24,22}/bin
       "${NVM_DIR:-$HOME/.nvm}"/versions/node/v*/bin(N/nOn))
for dir in "$path[@]"; do
  [[ "$dir" = /* && -x "$dir/node" && -x "$dir/npm" ]] || continue
  if "$dir/node" -e 'var v = process.versions.node.split("."); process.exit(+v[0] > 22 || (+v[0] === 22 && +v[1] >= 12) ? 0 : 1)'; then
    path=("$dir" "$path[@]")
    "$dir/node" senn dev || fail '预览未能完成。请查看上方错误，退出已有导播台后重试。若依赖缺失，请在项目目录联网运行 node senn setup。'
    exit 0
  fi
done
fail '未找到可用的 Node.js 22.12+ 和 npm。请安装含 npm 的 Node.js 24 后重试，或在已配置 Node 的终端进入项目目录运行 node senn dev。'
