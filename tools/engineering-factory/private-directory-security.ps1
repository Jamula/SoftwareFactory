# SPDX-License-Identifier: Apache-2.0
$ErrorActionPreference = 'Stop'
$paths = ConvertFrom-Json $env:SOFTWAREFACTORY_SECURITY_PATHS
$operation = $env:SOFTWAREFACTORY_SECURITY_OPERATION
$sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$identity = [System.Security.Principal.SecurityIdentifier]::new($sid)
$trustedSids = @(
  $sid,
  'S-1-5-18',
  'S-1-5-32-544',
  'S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464'
)
$dangerousRights =
  [System.Security.AccessControl.FileSystemRights]::Delete -bor
  [System.Security.AccessControl.FileSystemRights]::DeleteSubdirectoriesAndFiles -bor
  [System.Security.AccessControl.FileSystemRights]::ChangePermissions -bor
  [System.Security.AccessControl.FileSystemRights]::TakeOwnership
$entryRights =
  [System.Security.AccessControl.FileSystemRights]::WriteData -bor
  [System.Security.AccessControl.FileSystemRights]::AppendData -bor
  [System.Security.AccessControl.FileSystemRights]::CreateDirectories -bor
  [System.Security.AccessControl.FileSystemRights]::WriteData -bor
  0xF0000000
$fileChangeRights =
  $dangerousRights -bor
  [System.Security.AccessControl.FileSystemRights]::Write -bor
  0x10000000 -bor
  0x40000000

foreach ($path in $paths) {
  if ($operation -eq 'private-staging') {
    if ($paths.Count -ne 1) { throw 'UNSAFE_STAGING_DIR' }
    if (Test-Path -LiteralPath $path) { throw 'UNSAFE_STAGING_DIR' }
    $item = [System.IO.Directory]::CreateDirectory($path)
    $acl = $item.GetAccessControl()
    $acl.SetAccessRuleProtection($true, $false)
    foreach ($rule in @($acl.GetAccessRules($true, $true,
      [System.Security.Principal.SecurityIdentifier]))) {
      [void]$acl.RemoveAccessRuleSpecific($rule)
    }
    $rule = New-Object System.Security.AccessControl.FileSystemAccessRule(
      $identity,
      [System.Security.AccessControl.FileSystemRights]::FullControl,
      [System.Security.AccessControl.InheritanceFlags]'ContainerInherit, ObjectInherit',
      [System.Security.AccessControl.PropagationFlags]::None,
      [System.Security.AccessControl.AccessControlType]::Allow
    )
    $acl.SetAccessRule($rule)
    $item.SetAccessControl($acl)
    $verified = $item.GetAccessControl()
    $entries = @($verified.GetAccessRules($true, $true,
      [System.Security.Principal.SecurityIdentifier]))
    if ($entries.Count -ne 1) { throw 'UNSAFE_STAGING_DIR' }
    $entry = $entries[0]
    if (
      $entry.IsInherited -or
      $entry.IdentityReference.Value -ne $sid -or
      $entry.AccessControlType -ne 'Allow' -or
      $entry.FileSystemRights -ne 'FullControl' -or
      $entry.PropagationFlags -ne 'None'
    ) { throw 'UNSAFE_STAGING_DIR' }
    continue
  }

  $item = Get-Item -LiteralPath $path -Force
  if (
    ($operation -eq 'trusted-directory' -or $operation -eq 'trusted-ancestor') -and
    -not $item.PSIsContainer
  ) {
    throw 'UNSAFE_OUTPUT_DIR'
  }
  if (
    ($operation -eq 'inherit-file' -or $operation -eq 'trusted-existing-file') -and
    $item.PSIsContainer
  ) {
    throw 'UNSAFE_OUTPUT_FILE'
  }
  $acl = $item.GetAccessControl()
  if ($operation -eq 'trusted-directory' -or $operation -eq 'trusted-ancestor') {
    $owner = $acl.Owner
    $ownerSid = (New-Object System.Security.Principal.NTAccount($owner)).
      Translate([System.Security.Principal.SecurityIdentifier]).Value
    if ($trustedSids -notcontains $ownerSid) {
      throw 'UNSAFE_OUTPUT_DIR_ANCESTOR'
    }
    $rules = @($acl.GetAccessRules($true, $true,
      [System.Security.Principal.SecurityIdentifier]))
    foreach ($rule in $rules) {
      if (
        $operation -eq 'trusted-ancestor' -and
        $rule.PropagationFlags.HasFlag(
          [System.Security.AccessControl.PropagationFlags]::InheritOnly
        )
      ) { continue }
      $ruleSid = $rule.IdentityReference.Value
      $isTrusted = $trustedSids -contains $ruleSid
      $hasDangerousRights = (
        [int64]$rule.FileSystemRights -band [int64]$dangerousRights
      ) -ne 0
      if ($operation -eq 'trusted-directory') {
        $hasDangerousRights = $hasDangerousRights -or (
          [int64]$rule.FileSystemRights -band [int64]$entryRights
        ) -ne 0
      } elseif ($operation -eq 'trusted-ancestor') {
        $hasDangerousRights = $hasDangerousRights -or (
          [int64]$rule.FileSystemRights -band [int64]0xF0000000
        ) -ne 0
      }
      if (
        $rule.AccessControlType -eq 'Allow' -and
        $hasDangerousRights -and
        -not $isTrusted
      ) { throw 'UNSAFE_OUTPUT_DIR_ANCESTOR' }
    }
  } elseif ($operation -eq 'trusted-existing-file') {
    $owner = $acl.Owner
    $ownerSid = (New-Object System.Security.Principal.NTAccount($owner)).
      Translate([System.Security.Principal.SecurityIdentifier]).Value
    if ($trustedSids -notcontains $ownerSid) {
      throw 'UNSAFE_OUTPUT_FILE'
    }
    $rules = @($acl.GetAccessRules($true, $true,
      [System.Security.Principal.SecurityIdentifier]))
    foreach ($rule in $rules) {
      $ruleSid = $rule.IdentityReference.Value
      $isTrusted = $trustedSids -contains $ruleSid
      $hasDangerousRights = (
        [int64]$rule.FileSystemRights -band [int64]$fileChangeRights
      ) -ne 0
      if (
        $rule.AccessControlType -eq 'Allow' -and
        $hasDangerousRights -and
        -not $isTrusted
      ) { throw 'UNSAFE_OUTPUT_FILE' }
    }
  } elseif ($operation -eq 'inherit-file') {
    $acl.SetAccessRuleProtection($false, $false)
    $item.SetAccessControl($acl)
  } else {
    throw 'UNSAFE_WINDOWS_SECURITY_OPERATION'
  }
}
