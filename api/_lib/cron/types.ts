import type { IncomingMessage, ServerResponse } from "http";

/** The request/response shapes the cron handlers (api/cron/[job].ts) use. */
export interface CronRequest extends IncomingMessage {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  headers: Record<string, string | string[] | undefined>;
}

export interface CronResponse extends ServerResponse {
  status(code: number): CronResponse;
  json(data: any): CronResponse;
}
