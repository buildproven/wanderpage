-- Tool-call counts of the hosted MCP server (BUI-2377): one row per UTC day, tool name and outcome.
-- No subject, owner, story, argument or result is stored: only how many calls of a tool ended ok or in an error that day.
CREATE TABLE mcp_tool_usage (
  day date NOT NULL,
  tool text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('ok', 'error')),
  count bigint NOT NULL CHECK (count > 0),
  PRIMARY KEY (day, tool, outcome)
);
