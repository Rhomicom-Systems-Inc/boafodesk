import {
  API_SPEC_OPERATIONS_MAX,
  API_SPEC_SCHEMA_DEPTH_MAX,
  type ApiSchemaNode,
  type ApiSpecMedia,
  type ApiSpecOperation,
  type ApiSpecParameter,
  type ApiSpecView,
} from '@boafodesk/contracts';
import type { SpecDocuments } from './loader';
import { classifyRef, resolvePointer } from './refs';
import { clip, isObject, jsonText, own, plain } from './text';
import type { Warnings } from './warnings';

/** Most schema nodes in one view model, all operations together. */
export const SCHEMA_NODES_MAX = 50_000;
/** Longest chain of $refs to $refs followed before giving up. */
const REF_HOPS_MAX = 32;

const TEXT_MAX = 16 * 1024;
const NAME_MAX = 1024;
const EXAMPLE_MAX = 64 * 1024;
const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'] as const;
type Method = (typeof METHODS)[number];
type Format = ApiSpecView['format'];

/** A value and the document it sits in, which relative $refs resolve against. */
interface Located {
  value: unknown;
  doc: string;
}

/** Works out the spec's format, or null when it is not Swagger 2.0 or OpenAPI 3.0 or 3.1. */
export function specFormat(root: unknown): Format | null {
  const swagger = own(root, 'swagger');
  if (swagger === '2.0') return 'swagger-2.0';
  const openapi = own(root, 'openapi');
  if (typeof openapi !== 'string') return null;
  if (/^3\.0(\.\d+)?$/.test(openapi)) return 'openapi-3.0';
  if (/^3\.1(\.\d+)?$/.test(openapi)) return 'openapi-3.1';
  return null;
}

/**
 * Builds the view model the spec tab shows. Every string is cut to the
 * contract's limits, schemas stop at API_SPEC_SCHEMA_DEPTH_MAX levels and
 * at cycles, and the whole model stops at API_SPEC_OPERATIONS_MAX
 * operations and SCHEMA_NODES_MAX schema nodes.
 */
export function buildView(
  format: Format,
  documents: SpecDocuments,
  remote: boolean,
  warnings: Warnings,
): Omit<ApiSpecView, 'warnings'> {
  return new ViewBuilder(format, documents, warnings).build(remote);
}

class ViewBuilder {
  private readonly root: unknown;
  private schemaNodes = 0;
  private truncated = false;

  constructor(
    private readonly format: Format,
    private readonly documents: SpecDocuments,
    private readonly warnings: Warnings,
  ) {
    this.root = documents.get(documents.baseKey);
  }

  build(remote: boolean): Omit<ApiSpecView, 'warnings'> {
    const info = own(this.root, 'info');
    const version = own(info, 'version');
    const view = {
      format: this.format,
      title: plain(own(info, 'title'), NAME_MAX) ?? 'Untitled API',
      apiVersion:
        typeof version === 'string' || typeof version === 'number'
          ? clip(String(version), 256)
          : '',
      description: plain(own(info, 'description'), TEXT_MAX),
      servers: this.servers(),
      tags: this.tags(),
      remote,
      truncated: false,
    };
    view.truncated = this.truncated;
    return view;
  }

  // ---- $ref resolution ----

  /**
   * Follows $refs until a value without one. Returns null, with a warning,
   * when a ref cannot be resolved. key names the last target, refName its
   * last pointer token.
   */
  private deref(
    node: Located,
    at: string,
  ): (Located & { key: string | null; refName: string | null }) | null {
    let current = node;
    let key: string | null = null;
    let refName: string | null = null;
    const seen = new Set<string>();
    for (let hops = 0; ; hops += 1) {
      const ref = own(current.value, '$ref');
      if (typeof ref !== 'string') return { ...current, key, refName };
      if (hops >= REF_HOPS_MAX) {
        this.warnings.add(`Too many $refs in a row at ${clip(ref, 512)}`, at);
        return null;
      }
      const target = classifyRef(ref, current.doc);
      if (target.kind === 'refused') return null;
      const doc = this.documents.finalKey(target.kind === 'document' ? target.key : target.url);
      if (target.pointer === null) {
        this.warnings.add(`Unsupported $ref ${clip(ref, 512)}`, at);
        return null;
      }
      const targetKey = `${doc}#/${target.pointer.join('/')}`;
      if (seen.has(targetKey)) {
        this.warnings.add(`$ref loop at ${clip(ref, 512)}`, at);
        return null;
      }
      seen.add(targetKey);
      const value = this.documents.has(doc)
        ? resolvePointer(this.documents.get(doc), target.pointer)
        : undefined;
      if (value === undefined) {
        this.warnings.add(`Unresolved $ref ${clip(ref, 512)}`, at);
        return null;
      }
      key = targetKey;
      refName = target.pointer.at(-1) ?? null;
      current = { value, doc };
    }
  }

  // ---- Servers ----

  private servers(): ApiSpecView['servers'] {
    if (this.format === 'swagger-2.0') {
      const host = plain(own(this.root, 'host'), 1024);
      const basePath = plain(own(this.root, 'basePath'), 2048) ?? '';
      if (host === null) return basePath ? [{ url: basePath, description: null }] : [];
      const schemes = own(this.root, 'schemes');
      const list = Array.isArray(schemes) && schemes.length > 0 ? schemes : ['https'];
      return list
        .filter((scheme): scheme is string => typeof scheme === 'string')
        .slice(0, 50)
        .map((scheme) => ({
          url: clip(`${scheme}://${host}${basePath}`, 4096),
          description: null,
        }));
    }
    const servers = own(this.root, 'servers');
    if (!Array.isArray(servers)) return [];
    const result: ApiSpecView['servers'] = [];
    for (const server of servers) {
      const url = plain(own(server, 'url'), 4096);
      if (url === null) continue;
      result.push({ url, description: plain(own(server, 'description'), TEXT_MAX) });
      if (result.length >= 50) break;
    }
    return result;
  }

  // ---- Operations by tag ----

  private tags(): ApiSpecView['tags'] {
    const groups = new Map<
      string | null,
      { description: string | null; operations: ApiSpecOperation[] }
    >();
    const rootTags = own(this.root, 'tags');
    if (Array.isArray(rootTags)) {
      for (const tag of rootTags) {
        const name = plain(own(tag, 'name'), NAME_MAX);
        if (name !== null && !groups.has(name)) {
          groups.set(name, {
            description: plain(own(tag, 'description'), TEXT_MAX),
            operations: [],
          });
        }
      }
    }
    const untagged: ApiSpecOperation[] = [];
    let count = 0;
    const paths = own(this.root, 'paths');
    const rootDoc = this.documents.baseKey;
    outer: for (const [path, rawItem] of isObject(paths) ? Object.entries(paths) : []) {
      const at = `/paths/${escapeToken(path)}`;
      const item = this.deref({ value: rawItem, doc: rootDoc }, at);
      if (item === null || !isObject(item.value)) continue;
      for (const method of METHODS) {
        const operation = own(item.value, method);
        if (!isObject(operation)) continue;
        const tagNames = this.operationTags(operation);
        if (count + Math.max(1, tagNames.length) > API_SPEC_OPERATIONS_MAX) {
          this.truncated = true;
          this.warnings.add(`Only the first ${API_SPEC_OPERATIONS_MAX} operations are shown`, null);
          break outer;
        }
        const built = this.operation(path, method, operation, item, at);
        if (tagNames.length === 0) {
          untagged.push(built);
          count += 1;
          continue;
        }
        for (const name of tagNames) {
          let group = groups.get(name);
          if (!group) {
            group = { description: null, operations: [] };
            groups.set(name, group);
          }
          group.operations.push(built);
          count += 1;
        }
      }
    }
    const result: ApiSpecView['tags'] = [];
    for (const [tag, group] of groups) {
      if (group.operations.length > 0) result.push({ tag, ...group });
    }
    if (untagged.length > 0) result.push({ tag: null, description: null, operations: untagged });
    if (result.length > 1000) {
      this.truncated = true;
      this.warnings.add('Only the first 1000 tags are shown', null);
      return result.slice(0, 1000);
    }
    return result;
  }

  private operationTags(operation: Record<string, unknown>): string[] {
    const tags = own(operation, 'tags');
    if (!Array.isArray(tags)) return [];
    const names = new Set<string>();
    for (const tag of tags) {
      const name = plain(tag, NAME_MAX);
      if (name !== null) names.add(name);
    }
    return [...names];
  }

  private operation(
    path: string,
    method: Method,
    operation: Record<string, unknown>,
    item: Located,
    itemAt: string,
  ): ApiSpecOperation {
    const at = `${itemAt}/${method}`;
    const { parameters, body } = this.parameters(item, operation, at, itemAt);
    return {
      key: clip(`${method} ${path}`, 4096),
      operationId: plain(own(operation, 'operationId'), NAME_MAX),
      method,
      path: clip(path, 4096),
      summary: plain(own(operation, 'summary'), TEXT_MAX),
      description: plain(own(operation, 'description'), TEXT_MAX),
      deprecated: own(operation, 'deprecated') === true,
      parameters,
      requestBody:
        this.format === 'swagger-2.0'
          ? body
          : this.requestBody(own(operation, 'requestBody'), item.doc, `${at}/requestBody`),
      responses: this.responses(
        own(operation, 'responses'),
        operation,
        item.doc,
        `${at}/responses`,
      ),
      security: this.security(operation),
    };
  }

  // ---- Parameters ----

  private parameters(
    item: Located,
    operation: Record<string, unknown>,
    at: string,
    itemAt: string,
  ): { parameters: ApiSpecParameter[]; body: ApiSpecOperation['requestBody'] } {
    const merged = new Map<string, Located>();
    const collect = (list: unknown, doc: string, where: string): void => {
      if (!Array.isArray(list)) return;
      list.forEach((raw, index) => {
        const resolved = this.deref({ value: raw, doc }, `${where}/${index}`);
        if (resolved === null || !isObject(resolved.value)) return;
        const name = own(resolved.value, 'name');
        const location = own(resolved.value, 'in');
        if (typeof name !== 'string' || typeof location !== 'string') return;
        merged.set(`${location}\u0000${name}`, resolved);
      });
    };
    collect(own(item.value, 'parameters'), item.doc, `${itemAt}/parameters`);
    collect(own(operation, 'parameters'), item.doc, `${at}/parameters`);

    const parameters: ApiSpecParameter[] = [];
    const formFields: Array<{ name: string; required: boolean; schema: ApiSchemaNode }> = [];
    let body: ApiSpecOperation['requestBody'] = null;
    for (const param of merged.values()) {
      const value = param.value as Record<string, unknown>;
      const location = own(value, 'in');
      const name = plain(own(value, 'name'), NAME_MAX) ?? '';
      const required = own(value, 'required') === true;
      if (this.format === 'swagger-2.0' && location === 'body') {
        const schema = this.schema({ value: own(value, 'schema'), doc: param.doc }, at);
        body = {
          required,
          description: plain(own(value, 'description'), TEXT_MAX),
          contents: this.mediaTypes(operation, 'consumes').map((mediaType) => ({
            mediaType,
            schema,
            example: null,
          })),
        };
        continue;
      }
      if (this.format === 'swagger-2.0' && location === 'formData') {
        formFields.push({ name, required, schema: this.schema(param, at) });
        continue;
      }
      if (
        location !== 'path' &&
        location !== 'query' &&
        location !== 'header' &&
        location !== 'cookie'
      )
        continue;
      if (parameters.length >= 200) {
        this.truncated = true;
        continue;
      }
      parameters.push({
        name,
        in: location,
        required: location === 'path' ? true : required,
        deprecated: own(value, 'deprecated') === true,
        description: plain(own(value, 'description'), TEXT_MAX),
        schema: this.parameterSchema(param, at),
        example: this.example(value, param.doc, at),
      });
    }
    if (formFields.length > 0) {
      const consumes = this.mediaTypes(operation, 'consumes');
      const mediaType = consumes.includes('multipart/form-data')
        ? 'multipart/form-data'
        : 'application/x-www-form-urlencoded';
      body = {
        required: formFields.some((field) => field.required),
        description: null,
        contents: [{ mediaType, schema: this.formSchema(formFields), example: null }],
      };
    }
    return { parameters, body };
  }

  private parameterSchema(param: Located, at: string): ApiSchemaNode | null {
    // A Swagger 2.0 parameter is itself schema-like: type, format, items, enum.
    if (this.format === 'swagger-2.0') return this.schema(param, at);
    const schema = own(param.value, 'schema');
    if (schema !== undefined) return this.schema({ value: schema, doc: param.doc }, at);
    const content = own(param.value, 'content');
    if (isObject(content)) {
      const first = Object.values(content)[0];
      const inner = own(first, 'schema');
      if (inner !== undefined) return this.schema({ value: inner, doc: param.doc }, at);
    }
    return null;
  }

  private formSchema(
    fields: Array<{ name: string; required: boolean; schema: ApiSchemaNode }>,
  ): ApiSchemaNode {
    return {
      ...emptyNode(),
      type: 'object',
      properties: fields.slice(0, 200),
      truncated: fields.length > 200,
    };
  }

  // ---- Bodies and responses ----

  private requestBody(raw: unknown, doc: string, at: string): ApiSpecOperation['requestBody'] {
    if (raw === undefined) return null;
    const body = this.deref({ value: raw, doc }, at);
    if (body === null || !isObject(body.value)) return null;
    return {
      required: own(body.value, 'required') === true,
      description: plain(own(body.value, 'description'), TEXT_MAX),
      contents: this.content(own(body.value, 'content'), body.doc, `${at}/content`),
    };
  }

  private content(raw: unknown, doc: string, at: string): ApiSpecMedia[] {
    if (!isObject(raw)) return [];
    const result: ApiSpecMedia[] = [];
    for (const [mediaType, media] of Object.entries(raw)) {
      if (result.length >= 20) {
        this.truncated = true;
        break;
      }
      const where = `${at}/${escapeToken(mediaType)}`;
      const schema = own(media, 'schema');
      result.push({
        mediaType: clip(mediaType, 256),
        schema: schema === undefined ? null : this.schema({ value: schema, doc }, where),
        example: isObject(media) ? this.example(media, doc, where) : null,
      });
    }
    return result;
  }

  private responses(
    raw: unknown,
    operation: Record<string, unknown>,
    doc: string,
    at: string,
  ): ApiSpecOperation['responses'] {
    if (!isObject(raw)) return [];
    const result: ApiSpecOperation['responses'] = [];
    for (const [status, rawResponse] of Object.entries(raw)) {
      if (status.startsWith('x-')) continue;
      if (result.length >= 100) {
        this.truncated = true;
        break;
      }
      const where = `${at}/${escapeToken(status)}`;
      const response = this.deref({ value: rawResponse, doc }, where);
      if (response === null || !isObject(response.value)) {
        result.push({ status: clip(status, 16), description: null, contents: [] });
        continue;
      }
      let contents: ApiSpecMedia[];
      if (this.format === 'swagger-2.0') {
        const schemaValue = own(response.value, 'schema');
        const schema =
          schemaValue === undefined
            ? null
            : this.schema({ value: schemaValue, doc: response.doc }, where);
        const examples = own(response.value, 'examples');
        contents =
          schema === null && !isObject(examples)
            ? []
            : this.mediaTypes(operation, 'produces').map((mediaType) => {
                const example = own(examples, mediaType);
                return {
                  mediaType,
                  schema,
                  example: example === undefined ? null : jsonText(example, EXAMPLE_MAX),
                };
              });
      } else {
        contents = this.content(own(response.value, 'content'), response.doc, `${where}/content`);
      }
      result.push({
        status: clip(status, 16),
        description: plain(own(response.value, 'description'), TEXT_MAX),
        contents,
      });
    }
    return result;
  }

  /** consumes or produces of a Swagger 2.0 operation, else of the spec, else JSON. */
  private mediaTypes(operation: Record<string, unknown>, key: 'consumes' | 'produces'): string[] {
    const list = own(operation, key) ?? own(this.root, key);
    const types = Array.isArray(list)
      ? list
          .filter((type): type is string => typeof type === 'string')
          .map((type) => clip(type, 256))
      : [];
    return (types.length > 0 ? types : ['application/json']).slice(0, 20);
  }

  /** example, or the value of the first of examples, as JSON text. */
  private example(holder: Record<string, unknown>, doc: string, at: string): string | null {
    if (Object.hasOwn(holder, 'example')) return jsonText(holder.example, EXAMPLE_MAX);
    const examples = own(holder, 'examples');
    if (!isObject(examples)) return null;
    const first = Object.values(examples)[0];
    if (first === undefined) return null;
    const resolved = this.deref({ value: first, doc }, `${at}/examples`);
    if (resolved === null || !Object.hasOwn(resolved.value as object, 'value')) return null;
    return jsonText(own(resolved.value, 'value'), EXAMPLE_MAX);
  }

  private security(operation: Record<string, unknown>): string[] {
    const list = own(operation, 'security') ?? own(this.root, 'security');
    if (!Array.isArray(list)) return [];
    const names = new Set<string>();
    for (const requirement of list) {
      if (!isObject(requirement)) continue;
      for (const name of Object.keys(requirement)) {
        if (names.size >= 50) break;
        names.add(clip(name, NAME_MAX));
      }
    }
    return [...names];
  }

  // ---- Schemas ----

  private schema(node: Located, at: string): ApiSchemaNode {
    return this.schemaAt(node, at, 1, new Set());
  }

  private schemaAt(node: Located, at: string, level: number, open: Set<string>): ApiSchemaNode {
    if (this.schemaNodes >= SCHEMA_NODES_MAX) {
      this.truncated = true;
      return { ...emptyNode(), truncated: true };
    }
    this.schemaNodes += 1;

    let current = node;
    let refName: string | null = null;
    let key: string | null = null;
    const ref = own(node.value, '$ref');
    if (typeof ref === 'string') {
      const resolved = this.deref(node, at);
      if (resolved === null) {
        return {
          ...emptyNode(),
          refName: clip(ref, NAME_MAX),
          description: 'Unresolved reference',
        };
      }
      refName = resolved.refName === null ? null : clip(resolved.refName, NAME_MAX);
      key = resolved.key;
      if (key !== null && open.has(key)) return { ...emptyNode(), refName, cycle: true };
      current = resolved;
    }

    const value = current.value;
    if (!isObject(value)) return { ...emptyNode(), refName };
    const result = this.schemaFields(value, refName);
    if (level >= API_SPEC_SCHEMA_DEPTH_MAX) {
      result.truncated = hasChildren(value);
      if (result.truncated) this.truncated = true;
      return result;
    }

    const inner = key === null ? open : new Set(open).add(key);
    const child = (childValue: unknown, where: string): ApiSchemaNode =>
      this.schemaAt({ value: childValue, doc: current.doc }, where, level + 1, inner);

    const properties = own(value, 'properties');
    if (isObject(properties)) {
      const required = own(value, 'required');
      const requiredNames = new Set(
        Array.isArray(required) ? required.filter((name) => typeof name === 'string') : [],
      );
      const entries = Object.entries(properties);
      for (const [name, propertySchema] of entries.slice(0, 200)) {
        result.properties.push({
          name: clip(name, NAME_MAX),
          required: requiredNames.has(name),
          schema: child(propertySchema, `${at}/properties/${escapeToken(name)}`),
        });
      }
      if (entries.length > 200) {
        result.truncated = true;
        this.truncated = true;
      }
    }

    const items = own(value, 'items');
    const itemSchema = Array.isArray(items) ? items[0] : items;
    if (isObject(itemSchema)) result.items = child(itemSchema, `${at}/items`);

    for (const kind of ['allOf', 'oneOf', 'anyOf'] as const) {
      const list = own(value, kind);
      if (!Array.isArray(list)) continue;
      result.composition = {
        kind,
        schemas: list.slice(0, 50).map((member, index) => child(member, `${at}/${kind}/${index}`)),
      };
      if (list.length > 50) {
        result.truncated = true;
        this.truncated = true;
      }
      break;
    }
    return result;
  }

  private schemaFields(value: Record<string, unknown>, refName: string | null): ApiSchemaNode {
    const rawType = own(value, 'type');
    const types = Array.isArray(rawType)
      ? rawType.filter((type): type is string => typeof type === 'string')
      : typeof rawType === 'string'
        ? [rawType]
        : [];
    const enumList = own(value, 'enum');
    const examples = own(value, 'examples');
    let example: string | null = null;
    if (Object.hasOwn(value, 'example')) example = jsonText(value.example, EXAMPLE_MAX);
    else if (Array.isArray(examples) && examples.length > 0)
      example = jsonText(examples[0], EXAMPLE_MAX);
    else if (Object.hasOwn(value, 'default')) example = jsonText(value.default, EXAMPLE_MAX);
    return {
      ...emptyNode(),
      type: types.length > 0 ? clip(types.join(' | '), 256) : null,
      format: plain(own(value, 'format'), 256),
      title: plain(own(value, 'title'), NAME_MAX),
      description: plain(own(value, 'description'), TEXT_MAX),
      refName,
      nullable:
        own(value, 'nullable') === true ||
        own(value, 'x-nullable') === true ||
        types.includes('null'),
      deprecated: own(value, 'deprecated') === true,
      enumValues: Array.isArray(enumList)
        ? enumList.slice(0, 100).map((entry) => jsonText(entry, 1024))
        : [],
      example,
    };
  }
}

function emptyNode(): ApiSchemaNode {
  return {
    type: null,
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
  };
}

function hasChildren(value: Record<string, unknown>): boolean {
  return ['properties', 'items', 'allOf', 'oneOf', 'anyOf'].some(
    (key) => own(value, key) !== undefined,
  );
}

function escapeToken(token: string): string {
  return token.replace(/~/g, '~0').replace(/\//g, '~1');
}
