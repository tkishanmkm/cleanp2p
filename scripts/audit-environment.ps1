[CmdletBinding()]
param([switch]$GenerateSafeSecrets)

$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$OutputDirectory = Join-Path $env:LOCALAPPDATA "Wayones\env-audit"
New-Item -ItemType Directory -Force -Path $OutputDirectory | Out-Null

# Restrict the output directory before writing any generated credential material.
$CurrentIdentity = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$SystemIdentity = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-18")
$AdministratorsIdentity = New-Object System.Security.Principal.SecurityIdentifier("S-1-5-32-544")
$DirectorySecurity = New-Object System.Security.AccessControl.DirectorySecurity
$DirectorySecurity.SetAccessRuleProtection($true, $false)
foreach ($Identity in @($CurrentIdentity, $SystemIdentity, $AdministratorsIdentity)) {
  $Rule = [System.Security.AccessControl.FileSystemAccessRule]::new(
    $Identity,
    [System.Security.AccessControl.FileSystemRights]::FullControl,
    ([System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit),
    [System.Security.AccessControl.PropagationFlags]::None,
    [System.Security.AccessControl.AccessControlType]::Allow
  )
  [void]$DirectorySecurity.AddAccessRule($Rule)
}
Set-Acl -LiteralPath $OutputDirectory -AclObject $DirectorySecurity

$ExcludedDirectories = @(
  ".git", "node_modules", ".next", ".turbo", ".vercel", ".cache",
  "dist", "build", "coverage", "playwright-report", "test-results",
  "local-audit-logs", ".output"
)
$AllowedExtensions = @(
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".ps1",
  ".sql", ".yml", ".yaml", ".json", ".toml"
)
$EnvironmentNames = @{}
$ExamplePath = Join-Path $RepoRoot ".env.example"

# Read ONLY .env.example for documented names. No other env file is opened.
if (Test-Path -LiteralPath $ExamplePath -PathType Leaf) {
  foreach ($Line in [System.IO.File]::ReadAllLines($ExamplePath)) {
    if ($Line -match '^\s*([A-Z][A-Z0-9_]*)\s*=') {
      $EnvironmentNames[$Matches[1]] = $true
    }
  }
}

$Patterns = @(
  'process\.env\s*(?:\.\s*([A-Z][A-Z0-9_]*)|\[\s*["'']([A-Z][A-Z0-9_]*)["'']\s*\])',
  'import\.meta\.env\s*(?:\.\s*([A-Z][A-Z0-9_]*)|\[\s*["'']([A-Z][A-Z0-9_]*)["'']\s*\])',
  'Deno\.env\.get\(\s*["'']([A-Z][A-Z0-9_]*)["'']',
  'getEnv\(\s*["'']([A-Z][A-Z0-9_]*)["'']',
  'secrets\.([A-Z][A-Z0-9_]*)'
)
$ReferenceMap = @{}
$PendingDirectories = New-Object "System.Collections.Generic.Stack[string]"
$PendingDirectories.Push($RepoRoot)

while ($PendingDirectories.Count -gt 0) {
  $CurrentDirectory = $PendingDirectories.Pop()
  foreach ($Entry in (Get-ChildItem -LiteralPath $CurrentDirectory -Force -ErrorAction Stop)) {
    if ($Entry.PSIsContainer) {
      if ($ExcludedDirectories -notcontains $Entry.Name) {
        $PendingDirectories.Push($Entry.FullName)
      }
      continue
    }

    # Never read .env, .env.local, .env.production, or any other env file.
    if ($Entry.Name -match '^\.env($|\.)') { continue }
    if ($AllowedExtensions -notcontains $Entry.Extension.ToLowerInvariant()) { continue }
    if ($Entry.Name -in @("package-lock.json", "pnpm-lock.yaml", "bun.lockb")) { continue }

    $Content = [System.IO.File]::ReadAllText($Entry.FullName)
    $RelativePath = $Entry.FullName.Substring($RepoRoot.Length).TrimStart([char[]]@('\','/'))
    foreach ($Pattern in $Patterns) {
      foreach ($Match in [regex]::Matches($Content, $Pattern)) {
        $VariableName = $null
        foreach ($Group in $Match.Groups) {
          if ($Group.Success -and $Group.Value -match '^[A-Z][A-Z0-9_]*$') {
            $VariableName = $Group.Value
          }
        }
        if (!$VariableName) { continue }
        if (!$ReferenceMap.ContainsKey($VariableName)) {
          $ReferenceMap[$VariableName] = [System.Collections.Generic.SortedSet[string]]::new([StringComparer]::Ordinal)
        }
        $LineNumber = $Content.Substring(0, $Match.Index).Split([char]10).Length
        [void]$ReferenceMap[$VariableName].Add(("{0}:{1}" -f $RelativePath, $LineNumber))
      }
    }
  }
}

$ReferencedNames = @($ReferenceMap.Keys | Sort-Object)
$ExampleNames = @($EnvironmentNames.Keys | Sort-Object)
$MissingFromExample = @($ReferencedNames | Where-Object { !$EnvironmentNames.ContainsKey($_) })
$DocumentedButNotFound = @($ExampleNames | Where-Object { !$ReferenceMap.ContainsKey($_) })
$CurrentProcessNames = @(
  Get-ChildItem Env: | ForEach-Object { $_.Name } |
    Where-Object { $ReferencedNames -contains $_ -or $ExampleNames -contains $_ } |
    Sort-Object -Unique
)

$SafeSecretNames = @(
  "CHAIN_INGEST_SECRET",
  "CRON_SECRET_KEY",
  "DEPOSIT_WORKER_SECRET",
  "WITHDRAWAL_WORKER_SECRET",
  "WAYONES_P2P_EXPIRY_WORKER_SECRET",
  "GAS_ORACLE_SECRET",
  "EMAIL_FUNCTION_AUTH_SECRET"
)
$GeneratedSecretPath = $null
$GeneratedNames = @()
$SkippedExistingNames = @()

if ($GenerateSafeSecrets) {
  $GeneratedLines = New-Object "System.Collections.Generic.List[string]"
  $Rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
  try {
    foreach ($Name in $SafeSecretNames) {
      $ExistingLocalValue = [Environment]::GetEnvironmentVariable($Name, "Process")
      if (![string]::IsNullOrWhiteSpace($ExistingLocalValue)) {
        $SkippedExistingNames += $Name
        continue
      }
      $Bytes = New-Object byte[] 32
      $Rng.GetBytes($Bytes)
      $Hex = [BitConverter]::ToString($Bytes).Replace("-", "").ToLowerInvariant()
      [void]$GeneratedLines.Add(("{0}={1}" -f $Name, $Hex))
      $GeneratedNames += $Name
      [Array]::Clear($Bytes, 0, $Bytes.Length)
    }
  } finally {
    $Rng.Dispose()
  }

  if ($GeneratedLines.Count -gt 0) {
    $Stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $GeneratedSecretPath = Join-Path $OutputDirectory "generated-internal-secrets-$Stamp.txt"
    [System.IO.File]::WriteAllLines($GeneratedSecretPath, $GeneratedLines.ToArray(), [System.Text.Encoding]::ASCII)
  }
}

$Stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$ReportPath = Join-Path $OutputDirectory "environment-audit-$Stamp.md"
$Report = New-Object "System.Collections.Generic.List[string]"
[void]$Report.Add("# WAYONES environment-variable audit")
[void]$Report.Add("")
[void]$Report.Add(("Generated: {0}" -f (Get-Date -Format "yyyy-MM-dd HH:mm:ss zzz")))
[void]$Report.Add(("Repository: {0}" -f $RepoRoot))
[void]$Report.Add("")
[void]$Report.Add("## Summary")
[void]$Report.Add(("- Names referenced in scanned source/config files: {0}" -f $ReferencedNames.Count))
[void]$Report.Add(("- Names documented in .env.example: {0}" -f $ExampleNames.Count))
[void]$Report.Add(("- Referenced names missing from .env.example: {0}" -f $MissingFromExample.Count))
[void]$Report.Add(("- Documented names with no direct scanner match: {0}" -f $DocumentedButNotFound.Count))
[void]$Report.Add("")
[void]$Report.Add("## Code references")
foreach ($Name in $ReferencedNames) {
  [void]$Report.Add(("### {0}" -f $Name))
  foreach ($Reference in $ReferenceMap[$Name]) { [void]$Report.Add(("- {0}" -f $Reference)) }
}
[void]$Report.Add("")
[void]$Report.Add("## Referenced but missing from .env.example")
if ($MissingFromExample.Count -eq 0) {
  [void]$Report.Add("- None")
} else {
  foreach ($Name in $MissingFromExample) { [void]$Report.Add(("- {0}" -f $Name)) }
}
[void]$Report.Add("")
[void]$Report.Add("## .env.example names not found by direct scanning")
if ($DocumentedButNotFound.Count -eq 0) {
  [void]$Report.Add("- None")
} else {
  foreach ($Name in $DocumentedButNotFound) { [void]$Report.Add(("- {0}" -f $Name)) }
}
[void]$Report.Add("")
[void]$Report.Add("## Present in this PowerShell process (names only)")
if ($CurrentProcessNames.Count -eq 0) {
  [void]$Report.Add("- None of the scanned/documented names are set in this PowerShell process.")
} else {
  foreach ($Name in $CurrentProcessNames) { [void]$Report.Add(("- {0}" -f $Name)) }
}
[void]$Report.Add("")
[void]$Report.Add("## Secret-generation notes")
[void]$Report.Add("- No real .env file or secret-value file was read.")
[void]$Report.Add("- No existing encryption key, mnemonic, xpub, wallet private key, provider credential, or database key was generated or changed.")
[void]$Report.Add("- Current PowerShell environment names do not tell you what is configured in Render or Supabase.")
if ($GenerateSafeSecrets) {
  [void]$Report.Add(("- Newly generated internal token names: {0}" -f ($GeneratedNames -join ", ")))
  [void]$Report.Add(("- Skipped because already set in this PowerShell process: {0}" -f ($SkippedExistingNames -join ", ")))
  [void]$Report.Add("- Check Render, Supabase Edge Function secrets, and Vault before using a generated candidate. Never overwrite an existing remote value without a planned rotation.")
} else {
  [void]$Report.Add("- Safe token candidates were not generated. Re-run with -GenerateSafeSecrets only after reviewing the configuration guide.")
}
[System.IO.File]::WriteAllText($ReportPath, ($Report -join [Environment]::NewLine), [System.Text.Encoding]::UTF8)

Write-Host ("Source/config names found: {0}" -f $ReferencedNames.Count)
Write-Host ("Names in .env.example: {0}" -f $ExampleNames.Count)
Write-Host ("Missing from .env.example: {0}" -f $MissingFromExample.Count)
Write-Host ("Audit report: {0}" -f $ReportPath)
if ($GenerateSafeSecrets) {
  Write-Host ("Generated candidate names: {0}" -f ($GeneratedNames -join ", "))
  Write-Host ("Skipped local-existing names: {0}" -f ($SkippedExistingNames -join ", "))
  if ($GeneratedSecretPath) {
    Write-Host ("Generated values saved to a user/SYSTEM/Administrators-only file: {0}" -f $GeneratedSecretPath)
    Write-Warning "These are local candidates only. Confirm no existing remote integration secret before setting or rotating any value."
  } else {
    Write-Host "No new candidate values were generated."
  }
}
Write-Host "Secret values are never printed by this script."
