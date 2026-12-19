# E phase: real-machine E2E verification (run AFTER deploying + restarting DSH)
# Usage: powershell -NoProfile -ExecutionPolicy Bypass -File E2E-verify.ps1
# Pure ASCII output on purpose: Windows PowerShell 5.1 reads -File as ANSI, so non-ASCII text breaks quoting.
$ErrorActionPreference = 'Stop'
$base = "$env:DSH_WEB_URL/plugins/dsh-scope-switch"
if (-not $env:DSH_WEB_URL) { $base = 'http://127.0.0.1:56814/plugins/dsh-scope-switch' }
$sid = $env:DSH_SESSION_ID
if (-not $sid) { throw 'DSH_SESSION_ID is not set (run this inside a DSH session terminal)' }

function J($method, $path, $body) {
  $args = @{ Uri = $base + $path; Method = $method; TimeoutSec = 10; UseBasicParsing = $true }
  if ($body) { $args.Body = ($body | ConvertTo-Json -Compress); $args.ContentType = 'application/json' }
  $r = Invoke-WebRequest @args
  return ($r.Content | ConvertFrom-Json)
}

'=== 1. plugin service + host state ==='
$s = J 'GET' "/state?kind=session&sessionId=$sid"
"  version=$($s.version) epoch=$($s.epoch) selected=$($s.host.selected.Count) rows=$($s.host.rows.Count)"
"  inheritedOff=[$($s.host.inheritedOff -join ',')] effectiveOff=[$($s.host.effectiveOff -join ',')]"

'=== 2. installed but globally disabled bundles (reverse-enable candidates) ==='
$disabled = @($s.host.rows | Where-Object { $_.selected -eq $false -and $_.installed -ne $false })
if ($disabled.Count -eq 0) { '  none found; skip reverse-enable check'; exit 0 }
$disabled | Select-Object -First 10 | ForEach-Object { "  - $($_.id)  scopable=$($_.provisionalEligible)  reasons=[$($_.eligibleReasons -join ',')]" }

'=== 3. choose one candidate (script does NOT modify config) ==='
'  (a) click the [Allow] button on that row in the panel (POST /allow-bundle writes allowlist) '
'  (b) author dsh.scopeSafe is no longer required; structural/platform/compat gates still apply'
"  (c) POST $base/apply  {kind:'session',id:'$sid',section:'hostPlugins',off:[],on:['<bundleKey>']}"
'  (d) restart DSH, then verify its tools appear ONLY in this session, settings page still shows disabled'

'=== 4. current session host layer ==='
$layer = $s.host.layer
"  layer.off=[$($layer.off -join ',')] layer.on=[$($layer.on -join ',')]"
'=== done (read-only script; no config changed) ==='
