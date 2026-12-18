@echo off
cd /d "%~dp0"
node pipeline\update.mjs >> pipeline\update.log 2>&1
