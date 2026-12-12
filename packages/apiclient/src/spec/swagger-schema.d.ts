/** swagger-parser's JSON Schema check, used without its dereferencing. */
declare module '@apidevtools/swagger-parser/lib/validators/schema' {
  /** Throws a SyntaxError with details (Ajv errors) when api does not match its schema. */
  function validateSchema(api: unknown): void;
  export default validateSchema;
}
