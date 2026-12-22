@echo off
chcp 65001 >nul
title BlockForge Studio - 我的世界方块工坊
cd /d "%~dp0"
setlocal
if not defined PORT set "PORT=3567"
node -e "fetch('http://127.0.0.1:'+Number(process.env.PORT)+'/api/health',{signal:AbortSignal.timeout(1500)}).then(r=>r.json()).then(j=>process.exit(j.ok && j.data?.app==='BlockForge Studio' && j.data.status==='ok'?0:1)).catch(()=>process.exit(1))"
if not errorlevel 1 (
  echo [BlockForge] 方块工坊已在运行，直接打开
  start "" "http://127.0.0.1:%PORT%"
  exit /b 0
)
echo [BlockForge] 正在启动我的世界 3D 建筑蓝图与像素工坊...
node src/server.mjs --open
pause
