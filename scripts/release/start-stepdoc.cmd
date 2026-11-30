@echo off
setlocal
pushd "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo StepDoc needs Node.js 22.12 or newer installed. No app build or package install is needed.
  popd
  pause
  exit /b 1
)
node ".\serve.mjs" --open %*
set "stepdoc_exit=%errorlevel%"
popd
if not "%stepdoc_exit%"=="0" pause
exit /b %stepdoc_exit%
