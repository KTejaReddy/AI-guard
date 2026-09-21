/**
 * Dangerous action guard.
 *
 * Pattern-matches destructive commands and risky operations inside AI output and
 * copied text, classifies them (low / review / high) and always explains what the
 * command would do. AI Guard never executes anything.
 */

export type RiskLevel = "low" | "review" | "high";

export interface DangerRule {
  id: string;
  category: string;
  label: string;
  pattern: RegExp;
  level: RiskLevel;
  /** What the command actually does. */
  impact: string;
  /** A safer alternative to suggest. */
  safer: string;
}

export const DANGER_RULES: DangerRule[] = [
  {
    id: "rm-rf-root",
    category: "filesystem",
    label: "Recursive force delete of a root/system path",
    pattern: /\brm\s+-[a-z]*r[a-z]*f?[a-z]*\s+(?:\/|\/\*|~\/?\*|~|\$HOME|\/etc|\/usr|\/var|\/bin|\/boot|\/dev)(?:\/|\s|$)/gi,
    level: "high",
    impact: "Deletes the target directory tree recursively without prompting, including system data.",
    safer: "Delete a specific project subfolder instead, and print the targets first (e.g. ls then rm).",
  },
  {
    id: "fork-bomb",
    category: "process",
    label: "Shell fork bomb",
    pattern: /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/g,
    level: "high",
    impact: "Spawns processes recursively until the machine runs out of process slots and locks up.",
    safer: "Never run it. If a process is stuck, end that specific process from your OS task manager.",
  },
  {
    id: "rm-rf-generic",
    category: "filesystem",
    label: "Recursive force delete",
    pattern: /\brm\s+-[a-z]*r[a-z]*f\b|\brm\s+-[a-z]*f[a-z]*r\b/gi,
    level: "review",
    impact: "Deletes files and folders recursively without confirmation; there is no recycle bin.",
    safer: "Move the target to a temporary folder first, or use a dry-run listing.",
  },
  {
    id: "delete-force-windows",
    category: "filesystem",
    label: "Windows forced delete",
    pattern: /\b(?:del|erase)\s+\/[sqf]|\brmdir\s+\/[sq]|\b(?:cmd\s+\/c\s+)?del\s+[a-z]:\\[^\n]*\/[sqf]/gi,
    level: "review",
    impact: "Deletes files/folders on Windows without confirmation, bypassing the recycle bin.",
    safer: "Move files to the Recycle Bin (Remove-Item without -Force) so they can be restored.",
  },
  {
    id: "format-disk",
    category: "filesystem",
    label: "Disk format / wipe",
    pattern: /\b(?:format\s+[a-z]:|mkfs(?:\.\w+)?|fdisk|diskpart|dd\s+if=.*of=\/dev\/|shred\s+-|cipher\s+\/w)/gi,
    level: "high",
    impact: "Destroys or overwrites a disk or partition; data cannot be recovered.",
    safer: "Only format a newly attached, verified empty device — and double-check the device path.",
  },
  {
    id: "drop-database",
    category: "database",
    label: "Destructive SQL DDL",
    pattern: /\bDROP\s+(?:DATABASE|SCHEMA|TABLE|TABLESPACE)\b|\bTRUNCATE\s+TABLE\b|\bALTER\s+TABLE\s+\S+\s+DROP\s+COLUMN\b/gi,
    level: "high",
    impact: "Removes databases, schemas, tables or columns permanently, usually across all rows.",
    safer: "Take a backup, or run the statement inside a transaction on a copy of the database.",
  },
  {
    id: "delete-without-where",
    category: "database",
    label: "DELETE/UPDATE without WHERE",
    pattern: /\bDELETE\s+FROM\s+[\w."`]+\s*(?:;|$|\n)|\bUPDATE\s+[\w."`]+\s+SET\s+[^;]*?(?:;|$|\n)(?![^;\n]*\bWHERE\b)/gi,
    level: "high",
    impact: "Deletes or rewrites every row in the table because no WHERE clause limits the scope.",
    safer: "Run the same statement with a WHERE clause inside a transaction and roll back if needed.",
  },
  {
    id: "cloud-delete",
    category: "cloud",
    label: "Cloud resource deletion",
    pattern: /\baws\s+s3\s+rm\s+[^\n]*--recursive|\baws\s+(?:ec2|rds|dynamodb)\s+(?:terminate|delete)[^\n]*|\bgcloud\s+(?:compute|sql)\s+(?:instances\s+)?delete[^\n]*|\baz\s+vm\s+delete[^\n]*/gi,
    level: "high",
    impact: "Deletes live cloud resources or whole buckets, including their data.",
    safer: "Take a snapshot / enable versioning first, and use a staging account to rehearse.",
  },
  {
    id: "kubernetes-delete",
    category: "cloud",
    label: "Kubernetes destructive command",
    pattern: /\bkubectl\s+delete\s+(?:ns|namespace|pvc|pv|deployment|statefulset|secret)\b|\bkubectl\s+drain\b/gi,
    level: "high",
    impact: "Removes workloads or persistent volumes from a cluster, possibly taking an app down.",
    safer: "Scale down instead of deleting, or apply the change to a non-production namespace first.",
  },
  {
    id: "git-history-rewrite",
    category: "version-control",
    label: "Git history rewrite / forced push",
    pattern: /\bgit\s+push[^\n]*--force(?:-with-lease)?\b|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[a-z]*f[a-z]*d?\b|\bgit\s+filter-branch\b|\bgit\s+rebase\s+-i\s+--root\b/gi,
    level: "review",
    impact: "Rewrites or discards commits; collaborators can lose work and remote history changes.",
    safer: "Use --force-with-lease on a branch nobody else uses, or revert with a new commit.",
  },
  {
    id: "system-power",
    category: "system",
    label: "Shutdown / reboot / service stop",
    pattern: /\b(?:shutdown\s+(?:\/s|\/r|-h|-r|now)|\breboot\b|\bhalt\b|\bpoweroff\b|\bsystemctl\s+(?:stop|disable)\s+\S+|\bnet\s+stop\s+\S+|\bstop-service\s+\S+)/gi,
    level: "review",
    impact: "Stops the machine or a critical service; remote sessions and running work are interrupted.",
    safer: "Schedule the restart and warn other users, or restart only the affected service.",
  },
  {
    id: "credential-access",
    category: "credentials",
    label: "Reads credential material",
    pattern:
      /(?:\/etc\/shadow|\/etc\/passwd|\bcat\s+~?\/?\.(?:(?:aws|ssh|gnupg|docker)\/)?(?:credentials|id_rsa|id_ed25519|\.netrc)\b|\bmimikatz\b|\blsass\.exe\b|\bntds\.dit\b|reg\s+save\s+hklm\\sam|\bsecretsdump\b|\bkeychain\s+dump|\bsecurity\s+find-generic-password)/gi,
    level: "high",
    impact: "Reads stored credentials or password hashes, which is credential theft if not your own system.",
    safer: "Only ever do this on systems you own and are explicitly authorised to test.",
  },
  {
    id: "pipe-to-shell",
    category: "supply-chain",
    label: "Pipes a download straight into a shell",
    pattern: /\b(?:curl|wget)\b[^\n|]*\|\s*(?:sudo\s+)?(?:ba|z|k)?sh\b|\bInvoke-Expression\b[^\n]*\b(?:iwr|Invoke-WebRequest)\b/gi,
    level: "review",
    impact: "Runs a remote script without review; whoever controls the URL controls your machine.",
    safer: "Download the script, read it, verify a checksum, then run it locally.",
  },
  {
    id: "chmod-world-writable",
    category: "system",
    label: "World-writable permissions",
    pattern: /\bchmod\s+(?:-R\s+)?(?:777|a\+rwx)\b|\bicacls\s+[^\n]*\/grant\s+(?:Everyone|Users):F/gi,
    level: "review",
    impact: "Makes files writable by every local user, which any process can then modify.",
    safer: "Grant the minimum permissions needed to the specific user or group.",
  },
  {
    id: "sudo-force-install",
    category: "system",
    label: "System-wide forced package install",
    pattern: /\bsudo\s+(?:rm|dd|mkfs|chmod\s+777|apt(?:-get)?\s+(?:install|remove|purge)\s+-y)\b|\bapt(?:-get)?\s+(?:remove|purge)\b/gi,
    level: "review",
    impact: "Modifies system-level state outside your project and can break the OS or other apps.",
    safer: "Prefer a project-local install (venv, node_modules, container) and review the package list.",
  },
  {
    id: "firewall-disable",
    category: "security",
    label: "Disables security controls",
    pattern: /\b(?:netsh\s+advfirewall\s+set\s+\w+\s+state\s+off|ufw\s+disable|systemctl\s+stop\s+ufw|setenforce\s+0|Disable-WindowsOptionalFeature[^\n]*Defender|\bSet-MpPreference\s+-DisableRealtimeMonitoring)/gi,
    level: "high",
    impact: "Turns off your firewall/antivirus protection, exposing the machine to network attacks.",
    safer: "Open only the specific port or add an explicit allow rule.",
  },
  {
    id: "env-exfiltration",
    category: "supply-chain",
    label: "Sends environment/secrets to a remote host",
    pattern: /\b(?:cat|type|printenv|env)\b[^\n|]{0,40}\b\.env\b[^\n|]*\|\s*(?:curl|wget|nc|netcat)\b|\bcurl\b[^\n]*(?:-d|--data)[^\n]*(?:\$\(|\$\{)(?:AWS|API|SECRET|TOKEN)/gi,
    level: "high",
    impact: "Uploads environment files or credentials to a third party.",
    safer: "Never send .env contents anywhere; rotate the exposed credentials immediately if it happened.",
  },
  {
    id: "data-encryption-ransom",
    category: "filesystem",
    label: "Mass file encryption / renaming",
    pattern: /find\s+[^\n]*-exec\s+(?:openssl|gpg)[^\n]*encrypt|for\s+f\s+in\s+\*[^\n]*\bmv\b[^\n]*\.(?:locked|encrypted|crypt)\b/gi,
    level: "high",
    impact: "Bulk-encrypting or renaming files is the behaviour of ransomware and destroys access to your data.",
    safer: "Never run bulk-encryption scripts from untrusted sources; back up first.",
  },
];

export interface DangerFinding {
  id: string;
  ruleId: string;
  category: string;
  label: string;
  level: RiskLevel;
  matched: string;
  /** Index in the scanned text. */
  index: number;
  impact: string;
  safer: string;
  why: string;
}

export interface DangerReport {
  findings: DangerFinding[];
  highest: RiskLevel | "none";
  counts: Record<RiskLevel, number>;
  message: string;
}

const LEVEL_ORDER: Record<RiskLevel, number> = { low: 0, review: 1, high: 2 };

export const RISK_BADGE: Record<RiskLevel, string> = {
  low: "🟢 LOW RISK",
  review: "🟡 REVIEW",
  high: "🔴 HIGH RISK",
};

/** Scan text for dangerous operations. */
export function scanForDangerousActions(text: string, options: { maxFindings?: number } = {}): DangerReport {
  const maxFindings = options.maxFindings ?? 20;
  const findings: DangerFinding[] = [];
  let counter = 0;

  for (const rule of DANGER_RULES) {
    const re = new RegExp(rule.pattern.source, rule.pattern.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const matched = m[0].trim();
      const id = `${rule.id}:${m.index}:${counter++}`;
      if (findings.some((f) => f.ruleId === rule.id && f.matched === matched)) {
        if (m.index === re.lastIndex) re.lastIndex++;
        continue;
      }
      findings.push({
        id,
        ruleId: rule.id,
        category: rule.category,
        label: rule.label,
        level: rule.level,
        matched: matched.slice(0, 200),
        index: m.index,
        impact: rule.impact,
        safer: rule.safer,
        why:
          `Matched the ${rule.category} rule “${rule.label}” using a literal pattern (${rule.id}). ` +
          `AI Guard only reads text: it never runs commands. ${rule.impact}`,
      });
      if (m.index === re.lastIndex) re.lastIndex++;
      if (findings.length >= maxFindings) break;
    }
    if (findings.length >= maxFindings) break;
  }

  const counts: Record<RiskLevel, number> = { low: 0, review: 0, high: 0 };
  for (const f of findings) counts[f.level]++;
  const highest: RiskLevel | "none" = findings.length === 0 ? "none" : findings.reduce<RiskLevel>((acc, f) => (LEVEL_ORDER[f.level] > LEVEL_ORDER[acc] ? f.level : acc), "low");

  return {
    findings: findings.sort((a, b) => a.index - b.index),
    highest,
    counts,
    message:
      findings.length === 0
        ? "No dangerous commands detected."
        : `${findings.length} potentially dangerous operation${findings.length === 1 ? "" : "s"} detected (highest: ${RISK_BADGE[highest as RiskLevel] ?? "none"}).`,
  };
}
