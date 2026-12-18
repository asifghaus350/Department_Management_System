@echo off
cd /d "C:\Users\asifg\Desktop\Department_Management_System\server"
node --test "tests\integration\crossRoleConnectivity.int.mjs" > cr_out.txt 2>&1
findstr /c:"✖" cr_out.txt > cr_failures.txt 2>nul || echo no failures found
echo.
echo === CrossRole Connectivity Failures ===
type cr_failures.txt