import type { ApiSchemaNode } from '@boafodesk/contracts';
import { el, type Translate } from './dom';

function summaryLine(node: ApiSchemaNode, t: Translate): string {
  const parts: string[] = [];
  parts.push(node.type ?? t('schemaAnyType'));
  if (node.format) parts.push(`(${node.format})`);
  if (node.refName) parts.push(t('schemaRef', { name: node.refName }));
  if (node.nullable) parts.push(t('schemaNullable'));
  if (node.deprecated) parts.push(t('schemaDeprecated'));
  if (node.enumValues.length > 0) {
    parts.push(t('schemaEnum', { values: node.enumValues.join(', ') }));
  }
  if (node.example !== null) parts.push(t('schemaExample', { example: node.example }));
  return parts.join(' ');
}

/**
 * Renders a schema as nested lists. Every string from the spec is set as
 * text, so nothing in it is read as HTML. A node already open on its path to
 * the root shows a cycle marker, and a node cut at the depth limit shows a
 * truncated marker.
 */
export function renderSchema(node: ApiSchemaNode, t: Translate, label?: string): HTMLElement {
  const root = el('div', { class: 'kd-api-schema' });
  const head = el('div', { class: 'kd-api-schema-head kd-api-wrap' });
  if (label !== undefined) head.append(el('strong', {}, label), ' ');
  head.append(summaryLine(node, t));
  root.append(head);
  if (node.title) root.append(el('div', { class: 'kd-api-muted kd-api-wrap' }, node.title));
  if (node.description) {
    root.append(el('div', { class: 'kd-api-description' }, node.description));
  }
  if (node.cycle) root.append(el('div', { class: 'kd-badge' }, t('schemaCycle')));
  if (node.truncated) root.append(el('div', { class: 'kd-badge' }, t('schemaTruncated')));
  if (node.composition) {
    root.append(
      el('div', { class: 'kd-api-muted' }, t(`schemaComposition.${node.composition.kind}`)),
      el(
        'ul',
        {},
        ...node.composition.schemas.map((schema) => el('li', {}, renderSchema(schema, t))),
      ),
    );
  }
  if (node.properties.length > 0) {
    root.append(
      el(
        'ul',
        {},
        ...node.properties.map((property) =>
          el(
            'li',
            {},
            renderSchema(
              property.schema,
              t,
              property.required ? t('schemaRequiredName', { name: property.name }) : property.name,
            ),
          ),
        ),
      ),
    );
  }
  if (node.items) {
    root.append(el('ul', {}, el('li', {}, renderSchema(node.items, t, t('schemaItems')))));
  }
  return root;
}
