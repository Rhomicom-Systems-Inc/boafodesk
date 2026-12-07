import type { MainModule } from '@kentedesk/contracts';
import { BufferStore } from './buffer-store';

export const mainModule: MainModule = {
  id: 'workspace',
  register(registry) {
    const buffers = new BufferStore();
    registry.handle('buffer:get', (request) => buffers.get(request.bufferId));
    registry.handle('buffer:set', (request) => {
      buffers.set(request.bufferId, request.text, request.dirty);
    });
    registry.handle('buffer:delete', (request) => {
      buffers.delete(request.bufferId);
    });
  },
};
