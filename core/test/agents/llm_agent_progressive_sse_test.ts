/**
 * @license
 * Copyright 2026 Google LLC
 * SPDX-License-Identifier: Apache-2.0
 */

import {
  BaseLlm,
  FeatureName,
  FunctionTool,
  InMemoryRunner,
  LlmAgent,
  StreamingMode,
  createRunConfig,
  overrideFeatureEnabled,
  type BaseLlmConnection,
  type Event,
  type LlmRequest,
  type LlmResponse,
} from '@google/adk';
import {FinishReason, GenerateContentResponse} from '@google/genai';
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest';
import {z} from 'zod';
import {GeminiStreamingResponseAggregator} from '../../src/utils/streaming_utils.js';

function toGenerateContentResponse(
  llmResponse: LlmResponse,
): GenerateContentResponse {
  const response = new GenerateContentResponse();
  response.candidates = llmResponse.content
    ? [
        {
          content: llmResponse.content,
          finishReason: llmResponse.finishReason,
          finishMessage: llmResponse.errorMessage,
        },
      ]
    : [];
  response.usageMetadata = llmResponse.usageMetadata;
  return response;
}

class StreamingMockLlm extends BaseLlm {
  readonly receivedStreamFlags: Array<boolean | undefined> = [];
  private callCount = 0;

  constructor(private readonly streamChunks: readonly LlmResponse[]) {
    super({model: 'streaming-mock'});
  }

  override async *generateContentAsync(
    _llmRequest: LlmRequest,
    stream?: boolean,
  ): AsyncGenerator<LlmResponse, void, void> {
    this.receivedStreamFlags.push(stream);
    this.callCount += 1;

    if (this.callCount > 1) {
      yield {
        content: {
          role: 'model',
          parts: [{text: 'Task completed.'}],
        },
        partial: false,
      };
      return;
    }

    const aggregator = new GeminiStreamingResponseAggregator();
    for (const chunk of this.streamChunks) {
      for await (const processedChunk of aggregator.processResponse(
        toGenerateContentResponse(chunk),
      )) {
        yield processedChunk;
      }
    }

    const finalResponse = aggregator.close();
    if (finalResponse) {
      yield finalResponse;
    }
  }

  override async connect(_llmRequest: LlmRequest): Promise<BaseLlmConnection> {
    throw new Error('Live connection is not supported by StreamingMockLlm.');
  }
}

function createWeatherTool(executedLocations: string[]) {
  return new FunctionTool({
    name: 'getWeather',
    description: 'Returns weather information for a location.',
    parameters: z.object({location: z.string()}),
    execute: ({location}) => {
      executedLocations.push(location);
      return {
        temperature: 22,
        condition: 'sunny',
        location,
      };
    },
  });
}

describe('LlmAgent progressive SSE streaming', () => {
  beforeEach(() => {
    overrideFeatureEnabled(FeatureName.PROGRESSIVE_SSE_STREAMING, undefined);
    vi.stubEnv('ADK_ENABLE_PROGRESSIVE_SSE_STREAMING', '1');
    vi.stubEnv('ADK_DISABLE_PROGRESSIVE_SSE_STREAMING', undefined);
  });

  afterEach(() => {
    overrideFeatureEnabled(FeatureName.PROGRESSIVE_SSE_STREAMING, undefined);
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('buffers streamed partial function calls and executes each exactly once on the final aggregated event', async () => {
    const executedLocations: string[] = [];
    const mockModel = new StreamingMockLlm([
      {
        content: {
          role: 'model',
          parts: [{text: 'Checking weather...'}],
        },
      },
      {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                name: 'getWeather',
                args: {location: 'Tokyo'},
              },
            },
          ],
        },
      },
      {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                name: 'getWeather',
                args: {location: 'New York'},
              },
            },
          ],
        },
        finishReason: FinishReason.STOP,
      },
    ]);

    const agent = new LlmAgent({
      name: 'weatherAgent',
      model: mockModel,
      tools: [createWeatherTool(executedLocations)],
    });
    const runner = new InMemoryRunner({
      agent,
      appName: 'progressive-sse-app',
    });
    const session = await runner.sessionService.createSession({
      appName: runner.appName,
      userId: 'user-1',
    });

    const events: Event[] = [];
    for await (const event of runner.runAsync({
      userId: 'user-1',
      sessionId: session.id,
      newMessage: {
        role: 'user',
        parts: [{text: 'What is the weather?'}],
      },
      runConfig: createRunConfig({streamingMode: StreamingMode.SSE}),
    })) {
      events.push(event);
    }

    expect(mockModel.receivedStreamFlags).toEqual([true, true]);
    expect(events).toHaveLength(6);
    expect(executedLocations).toEqual(['Tokyo', 'New York']);

    expect(events[0]?.partial).toBe(true);
    expect(events[0]?.content?.parts?.[0]?.text).toBe('Checking weather...');

    expect(events[1]?.partial).toBe(true);
    expect(events[1]?.content?.parts?.[0]?.functionCall).toEqual(
      expect.objectContaining({
        name: 'getWeather',
        args: {location: 'Tokyo'},
      }),
    );

    expect(events[2]?.partial).toBe(true);
    expect(events[2]?.content?.parts?.[0]?.functionCall).toEqual(
      expect.objectContaining({
        name: 'getWeather',
        args: {location: 'New York'},
      }),
    );

    expect(events[3]?.partial).toBe(false);
    expect(events[3]?.content?.parts).toHaveLength(3);
    expect(events[3]?.content?.parts?.[0]?.text).toBe('Checking weather...');
    expect(events[3]?.content?.parts?.[1]?.functionCall).toEqual(
      expect.objectContaining({
        name: 'getWeather',
        args: {location: 'Tokyo'},
      }),
    );
    expect(events[3]?.content?.parts?.[2]?.functionCall).toEqual(
      expect.objectContaining({
        name: 'getWeather',
        args: {location: 'New York'},
      }),
    );

    expect(events[4]?.partial).toBeFalsy();
    expect(events[4]?.content?.parts).toHaveLength(2);
    expect(events[4]?.content?.parts?.[0]?.functionResponse).toEqual(
      expect.objectContaining({
        name: 'getWeather',
        response: expect.objectContaining({location: 'Tokyo'}),
      }),
    );
    expect(events[4]?.content?.parts?.[1]?.functionResponse).toEqual(
      expect.objectContaining({
        name: 'getWeather',
        response: expect.objectContaining({location: 'New York'}),
      }),
    );

    expect(events[5]?.partial).toBe(false);
    expect(events[5]?.content?.parts?.[0]?.text).toBe('Task completed.');
  });

  it('preserves thought, text, and function call part ordering in progressive SSE aggregation', async () => {
    const executedLocations: string[] = [];
    const mockModel = new StreamingMockLlm([
      {
        content: {
          role: 'model',
          parts: [{text: 'Initial thought part 1. ', thought: true}],
        },
      },
      {
        content: {
          role: 'model',
          parts: [{text: 'Initial thought part 2.', thought: true}],
        },
      },
      {
        content: {
          role: 'model',
          parts: [{text: 'Let me check Tokyo. '}],
        },
      },
      {
        content: {
          role: 'model',
          parts: [{text: 'And New York too.'}],
        },
      },
      {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                name: 'getWeather',
                args: {location: 'Tokyo'},
              },
            },
          ],
        },
      },
      {
        content: {
          role: 'model',
          parts: [
            {text: 'Now processing second thought part 1. ', thought: true},
          ],
        },
      },
      {
        content: {
          role: 'model',
          parts: [{text: 'Second thought part 2.', thought: true}],
        },
      },
      {
        content: {
          role: 'model',
          parts: [
            {
              functionCall: {
                name: 'getWeather',
                args: {location: 'New York'},
              },
            },
          ],
        },
        finishReason: FinishReason.STOP,
      },
    ]);

    const agent = new LlmAgent({
      name: 'orderingTestAgent',
      model: mockModel,
      tools: [createWeatherTool(executedLocations)],
    });
    const runner = new InMemoryRunner({
      agent,
      appName: 'progressive-sse-app',
    });
    const session = await runner.sessionService.createSession({
      appName: runner.appName,
      userId: 'user-1',
    });

    const events: Event[] = [];
    for await (const event of runner.runAsync({
      userId: 'user-1',
      sessionId: session.id,
      newMessage: {
        role: 'user',
        parts: [{text: 'What is the weather?'}],
      },
      runConfig: createRunConfig({streamingMode: StreamingMode.SSE}),
    })) {
      events.push(event);
    }

    expect(mockModel.receivedStreamFlags).toEqual([true, true]);
    expect(executedLocations).toEqual(['Tokyo', 'New York']);

    const aggregatedEvent = events.find(
      (event) =>
        !event.partial &&
        event.author === 'orderingTestAgent' &&
        (event.content?.parts?.length ?? 0) > 2,
    );
    expect(aggregatedEvent).toBeDefined();

    const parts = aggregatedEvent?.content?.parts ?? [];
    expect(parts).toHaveLength(5);
    expect(parts[0]).toEqual(
      expect.objectContaining({
        thought: true,
        text: 'Initial thought part 1. Initial thought part 2.',
      }),
    );
    expect(parts[1]?.thought).toBeFalsy();
    expect(parts[1]?.text).toBe('Let me check Tokyo. And New York too.');
    expect(parts[2]?.functionCall).toEqual(
      expect.objectContaining({
        name: 'getWeather',
        args: {location: 'Tokyo'},
      }),
    );
    expect(parts[3]).toEqual(
      expect.objectContaining({
        thought: true,
        text: 'Now processing second thought part 1. Second thought part 2.',
      }),
    );
    expect(parts[4]?.functionCall).toEqual(
      expect.objectContaining({
        name: 'getWeather',
        args: {location: 'New York'},
      }),
    );
  });
});
