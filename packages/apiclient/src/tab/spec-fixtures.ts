import type { ApiSchemaNode, ApiSpecOperation, ApiSpecView } from '@boafodesk/contracts';

export function schema(overrides: Partial<ApiSchemaNode> = {}): ApiSchemaNode {
  return {
    type: 'string',
    format: null,
    title: null,
    description: null,
    refName: null,
    nullable: false,
    deprecated: false,
    enumValues: [],
    example: null,
    properties: [],
    items: null,
    composition: null,
    cycle: false,
    truncated: false,
    ...overrides,
  };
}

export function operation(overrides: Partial<ApiSpecOperation> = {}): ApiSpecOperation {
  return {
    key: 'get /pets/{petId}',
    operationId: 'getPet',
    method: 'get',
    path: '/pets/{petId}',
    summary: 'Get a pet',
    description: null,
    deprecated: false,
    parameters: [
      {
        name: 'petId',
        in: 'path',
        required: true,
        deprecated: false,
        description: null,
        schema: schema({ type: 'integer' }),
        example: '7',
      },
      {
        name: 'verbose',
        in: 'query',
        required: false,
        deprecated: false,
        description: 'More detail',
        schema: schema({ type: 'boolean' }),
        example: null,
      },
    ],
    requestBody: null,
    responses: [
      {
        status: '200',
        description: 'The pet',
        contents: [
          { mediaType: 'application/json', schema: schema({ type: 'object' }), example: null },
        ],
      },
    ],
    security: [],
    ...overrides,
  };
}

export function specView(overrides: Partial<ApiSpecView> = {}): ApiSpecView {
  return {
    format: 'openapi-3.0',
    title: 'Pet store',
    apiVersion: '1.2.3',
    description: null,
    servers: [{ url: 'https://api.example.com/v1', description: 'Production' }],
    tags: [{ tag: 'pets', description: null, operations: [operation()] }],
    warnings: [],
    remote: false,
    truncated: false,
    ...overrides,
  };
}
