/** Stylesheets are bundled by Vite; importing one has no value. */
declare module '*.css';

/** Vite builds the file as a worker script and exports its constructor. */
declare module '*?worker' {
  const WorkerConstructor: new (options?: { name?: string }) => Worker;
  export default WorkerConstructor;
}
