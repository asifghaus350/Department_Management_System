@echo off
cd /d "C:\Users\asifg\Desktop\Department_Management_System\server"
node --test "tests\integration\coursework.int.mjs" > coursework_out.txt 2>&1
findstr /c:"✖" coursework_out.txt > cw_failures.txt 2>nul || echo no failures found
echo.
echo === Coursework Failures ===
type cw_failures.txt
echo.
echo === Test summary ===
findstr /c:"pass" coursework_out.txt >nul
findstr /c:"fail" coursework_out.txt >nul
echo.