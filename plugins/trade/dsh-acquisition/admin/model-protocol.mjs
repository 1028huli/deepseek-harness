/** Accepted OpenAI chat fields for a model selected by its company configuration ID. */
import { z } from './http-dependencies.mjs'

/** Provider request budget inside the company API's transport deadline. */
export const providerTimeoutMs = 45_000

const toolCall = z.object({
  id: z.string().min(1),
  type: z.literal('function'),
  function: z.object({ name: z.string().min(1), arguments: z.string() }).strict(),
}).strict()

/** The server selects the endpoint, credentials, provider model ID and response mode. */
export const nativeChat = z.object({
  modelId: z.string().uuid(),
  request: z.object({
    messages: z.array(z.union([
      z.object({ role: z.enum(['system', 'user']), content: z.string() }).strict(),
      z.object({
        role: z.literal('assistant'),
        content: z.string().nullable(),
        tool_calls: z.array(toolCall).min(1).optional(),
      }).strict(),
      z.object({ role: z.literal('tool'), tool_call_id: z.string().min(1), content: z.string() }).strict(),
    ])).min(1),
    tools: z.array(z.object({
      type: z.literal('function'),
      function: z.object({
        name: z.string().min(1),
        description: z.string(),
        parameters: z.record(z.string(), z.unknown()),
      }).strict(),
    }).strict()).optional(),
    max_tokens: z.number().int().positive().optional(),
    temperature: z.number().finite().optional(),
    stop: z.array(z.string()).optional(),
  }).strict(),
}).strict()

/** Only text, requested functions, finish status and token counts may reach the client. */
export const modelReply = z.object({
  choices: z.array(z.object({
    finish_reason: z.string().nullable().optional(),
    message: z.object({
      content: z.string().nullish(),
      tool_calls: z.array(z.object({
        id: z.string().min(1),
        function: z.object({ name: z.string().min(1), arguments: z.string() }),
      })).optional(),
    }),
  })).min(1),
  usage: z.object({
    prompt_tokens: z.number().int().nonnegative(),
    completion_tokens: z.number().int().nonnegative(),
    total_tokens: z.number().int().nonnegative().optional(),
  }).nullish(),
})
