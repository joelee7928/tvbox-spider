#!/data/data/com.termux/files/usr/bin/bash
# Termux:Boot 开机自启脚本
# 位置：~/.termux/boot/tvbox.sh（安装脚本会自动复制到这里）
# 前提：已安装 Termux:Boot，且与 Termux 同渠道（F-Droid / GitHub）
sleep 5
$HOME/bin/tvbox start
