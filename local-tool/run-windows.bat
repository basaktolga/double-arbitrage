@echo off
rem Double-click this, or point Windows Task Scheduler at it. Runs one round and uploads.
rem To repeat every 15 minutes instead, change the last line to:  py run.py --loop 15
cd /d "%~dp0"
py run.py
