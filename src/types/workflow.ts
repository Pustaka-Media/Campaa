export type NodeCategory =
  | 'trigger'
  | 'ai_agent'
  | 'http_api'
  | 'condition'
  | 'transform'
  | 'connector';

export type SourcePort = 'default' | 'true' | 'false';

export interface NodeConfig {
  // Trigger config
  triggerKind?: 'webhook' | 'schedule' | 'manual';
  webhookPath?: string;
  intervalSeconds?: number;
  samplePayload?: string;

  // AI Agent config
  model?: string;
  systemPrompt?: string;
  userPromptTemplate?: string;

  // HTTP / API config
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  url?: string;
  headersJson?: string;
  bodyJson?: string;
  authType?: 'none' | 'bearer' | 'api_key';
  authHeaderName?: string;
  /** Secret untuk bearer/API key. Disimpan bersama definisi workflow. */
  authSecret?: string;

  // Condition config
  conditionExpression?: string;

  // Transform config
  transformMappingJson?: string;

  // Connector config
  serviceName?: string;
  actionName?: string;
  targetEndpoint?: string;
  messageTemplate?: string;
}

export interface WorkflowNode {
  id: string;
  type: string;
  title: string;
  subtitle: string;
  category: NodeCategory;
  x: number;
  y: number;
  config: NodeConfig;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  sourcePort?: SourcePort;
  label?: string;
}

export interface WorkflowDefinition {
  id: string;
  name: string;
  description: string;
  active24x7: boolean;
  scheduleIntervalSec: number;
  triggerType: 'webhook' | 'schedule' | 'manual';
  updatedAt: string;
  /** Kunci acak untuk endpoint webhook publik per workflow. */
  webhookKey?: string;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export type NodeRunStatus = 'idle' | 'running' | 'success' | 'error' | 'skipped';

export interface NodeExecutionStep {
  nodeId: string;
  nodeTitle: string;
  category: NodeCategory;
  status: 'success' | 'error' | 'skipped';
  durationMs: number;
  input: unknown;
  output: unknown;
  error?: string;
  timestamp: string;
}

export interface ExecutionRun {
  id: string;
  workflowId: string;
  workflowName: string;
  startedAt: string;
  finishedAt: string;
  totalDurationMs: number;
  status: 'success' | 'error';
  triggerSource: 'manual' | 'scheduler_24x7' | 'webhook';
  steps: NodeExecutionStep[];
}

export interface ApiConnectorTemplate {
  id: string;
  name: string;
  vendor: string;
  category: 'Messaging' | 'Productivity' | 'AI & Data' | 'Payments' | 'Developer';
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  baseUrl: string;
  authType: 'none' | 'bearer' | 'api_key';
  authHeaderName: string;
  sampleHeadersJson: string;
  sampleBodyJson: string;
  description: string;
}
