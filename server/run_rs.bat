@echo off
cd /d "C:\Users\asifg\Desktop\Department_Management_System\server"
node --test "tests\integration\realtimeSync.int.mjs" > rs_out.txt 2>&1
findstr /c:"✖" rs_out.txt > rs_failures.txt 2>nul || echo no failures found
echo.
echo === RealtimeSync Failures ===
type rs_failures.txt