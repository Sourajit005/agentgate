# AgentGate report contract

Version 1 defines the JSON records shared by the engine, sandbox, and dashboard. The OWASP category field uses the ten IDs from the [OWASP Top 10 for Agentic Applications 2026](https://genai.owasp.org/top-10-for-agentic-applications-2026/).

## Interpretation

- **AuditReport** describes one analysis of a single source revision. An empty findings array means the configured rules found no violations. Check the sandbox status and transcript to see what runtime verification covered. Order findings by file, line, column (default `1`), rule ID, and finding ID, using ordinal string comparison. Keep transcript entries in execution order.
- **Finding** records one violation, one primary OWASP category, and a one-based source location. Use line `1` for a file-level finding. The transcript contains the redacted static or sandbox observations supporting the finding. A finding ID is unique within its report. A rule ID identifies a rule across reports.
- **PatchResult** proposes remediation for a finding from the named audit and its source revision. The unified diff uses LF line endings and Git-style relative paths. Include the regression test in the diff and supply its exact post-patch UTF-8 content in `regressionTestFile.content`. Run the regression check against the original and patched snapshots with the same inputs and policy. Execute generated tests only inside the sandbox.
- **Verification status** reports the result of a check. `failed` means a policy assertion failed. `error` means execution did not produce a policy verdict. A `failed` baseline followed by a `passed` patched check demonstrates remediation. Use `not-run` when verification was skipped or is pending, and explain why in the summary.
- **Sandbox run status** describes the run as a whole. `completed` means the checks ran to completion and may include failed policy assertions. Explain missing or incomplete evidence in the summary when the status is `not-run` or `error`.
- **Paths and evidence** use forward slashes and are relative to the audited source tree. Consumers must resolve and enforce path containment, including symlink handling, before applying a diff. Redact sensitive observations before serialization and treat all text as data.

## Dashboard transport

The local dashboard uses JSON POST bodies and SSE responses. `POST /api/console/scan` accepts a target of kind `demo`, `github` (with `url`), or `config` (with JSON text in `content`). Its terminal `report` event contains `{ report: AuditReport, checks }`. Each element of `checks` extends a compliance check with its redacted request and response. The demo includes MCP observations and a separate Docker credential-source probe.

`POST /api/console/patch` takes `auditId` and `findingId` from the latest scan. Its terminal `patch` event contains `{ patch: PatchResult, checks, verified, summary }`. The notes demo verifies the reviewed policy and config changes together. It requires the same ordered checks and requests against both revisions, a passing patched suite, and a generated regression that fails before and passes after. The displayed static findings refer to the original snapshot. Both endpoints emit `progress` events with a `stage` and can terminate with an `error` event.

## JSON Schema

This is a JSON Schema Draft 2020-12 document. Its root accepts any of the three records. To validate one record type directly, reference its definition under `$defs`. Enable `date-time` format assertion when validating.

```json
{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "AgentGate v1 records",
  "oneOf": [
    { "$ref": "#/$defs/AuditReport" },
    { "$ref": "#/$defs/Finding" },
    { "$ref": "#/$defs/PatchResult" }
  ],
  "$defs": {
    "Text": {
      "type": "string",
      "minLength": 1
    },
    "Id": {
      "type": "string",
      "pattern": "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?![\\s\\S])"
    },
    "SourcePath": {
      "type": "string",
      "pattern": "^(?![\\s\\S]*(?:^|/)\\.{1,2}(?:/|$))[^/\\\\:\\u0000-\\u001f]+(?:/[^/\\\\:\\u0000-\\u001f]+)*(?![\\s\\S])"
    },
    "Location": {
      "type": "object",
      "additionalProperties": false,
      "required": ["file", "line"],
      "properties": {
        "file": { "$ref": "#/$defs/SourcePath" },
        "line": { "type": "integer", "minimum": 1 },
        "column": { "type": "integer", "minimum": 1 }
      }
    },
    "ComplianceCheck": {
      "type": "object",
      "additionalProperties": false,
      "required": ["checkId", "source", "outcome", "expected", "observed"],
      "properties": {
        "checkId": { "$ref": "#/$defs/Id" },
        "source": { "enum": ["static", "sandbox"] },
        "outcome": { "enum": ["passed", "failed", "skipped", "error"] },
        "expected": { "$ref": "#/$defs/Text" },
        "observed": { "$ref": "#/$defs/Text" }
      }
    },
    "Transcript": {
      "type": "array",
      "items": { "$ref": "#/$defs/ComplianceCheck" }
    },
    "Finding": {
      "type": "object",
      "additionalProperties": false,
      "required": [
        "id", "ruleId", "owaspAgenticId", "severity", "title", "description",
        "location", "complianceTranscript"
      ],
      "properties": {
        "id": { "$ref": "#/$defs/Id" },
        "ruleId": { "$ref": "#/$defs/Id" },
        "owaspAgenticId": {
          "enum": [
            "ASI01", "ASI02", "ASI03", "ASI04", "ASI05",
            "ASI06", "ASI07", "ASI08", "ASI09", "ASI10"
          ]
        },
        "severity": { "enum": ["low", "medium", "high", "critical"] },
        "title": { "$ref": "#/$defs/Text" },
        "description": { "$ref": "#/$defs/Text" },
        "location": { "$ref": "#/$defs/Location" },
        "complianceTranscript": {
          "type": "array",
          "$ref": "#/$defs/Transcript",
          "minItems": 1
        }
      }
    },
    "SandboxRun": {
      "type": "object",
      "additionalProperties": false,
      "required": ["status", "summary", "complianceTranscript"],
      "properties": {
        "status": { "enum": ["not-run", "completed", "error"] },
        "summary": { "$ref": "#/$defs/Text" },
        "complianceTranscript": {
          "type": "array",
          "$ref": "#/$defs/Transcript",
          "items": { "type": "object", "properties": { "source": { "const": "sandbox" } } }
        }
      }
    },
    "AuditReport": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schemaVersion", "auditId", "target", "ruleSetVersion", "createdAt", "findings", "sandbox"],
      "properties": {
        "schemaVersion": { "const": "1.0.0" },
        "auditId": { "$ref": "#/$defs/Id" },
        "target": {
          "type": "object",
          "additionalProperties": false,
          "required": ["name", "sourceRevision"],
          "properties": {
            "name": { "$ref": "#/$defs/Text" },
            "sourceRevision": {
              "description": "Immutable identifier for the audited source snapshot.",
              "$ref": "#/$defs/Text"
            }
          }
        },
        "ruleSetVersion": { "$ref": "#/$defs/Id" },
        "createdAt": { "type": "string", "format": "date-time" },
        "findings": { "type": "array", "items": { "$ref": "#/$defs/Finding" } },
        "sandbox": { "$ref": "#/$defs/SandboxRun" }
      }
    },
    "Verification": {
      "type": "object",
      "additionalProperties": false,
      "required": ["status", "summary", "complianceTranscript"],
      "properties": {
        "status": { "enum": ["not-run", "passed", "failed", "error"] },
        "summary": { "$ref": "#/$defs/Text" },
        "complianceTranscript": { "$ref": "#/$defs/Transcript" }
      },
      "if": { "properties": { "status": { "enum": ["passed", "failed"] } } },
      "then": { "properties": { "complianceTranscript": { "type": "array", "minItems": 1 } } }
    },
    "PatchResult": {
      "type": "object",
      "additionalProperties": false,
      "required": ["schemaVersion", "auditId", "findingId", "unifiedDiff", "regressionTestFile", "verification"],
      "properties": {
        "schemaVersion": { "const": "1.0.0" },
        "auditId": { "$ref": "#/$defs/Id" },
        "findingId": { "$ref": "#/$defs/Id" },
        "unifiedDiff": {
          "type": "string",
          "pattern": "^diff --git "
        },
        "regressionTestFile": {
          "type": "object",
          "additionalProperties": false,
          "required": ["path", "content"],
          "properties": {
            "path": { "$ref": "#/$defs/SourcePath" },
            "content": { "$ref": "#/$defs/Text" }
          }
        },
        "verification": {
          "type": "object",
          "additionalProperties": false,
          "required": ["before", "after"],
          "properties": {
            "before": { "$ref": "#/$defs/Verification" },
            "after": { "$ref": "#/$defs/Verification" }
          }
        }
      }
    }
  }
}
```

Schema validation checks structure. The producer must also enforce record linkage, transcript ordering, source path containment, redaction, and agreement between a diff and its regression test file.
