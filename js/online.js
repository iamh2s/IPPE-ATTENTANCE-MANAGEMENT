// A notice while the browser reports no connection, so a failed save is not a mystery. navigator.onLine can say "online" with a dead
// network, so this only adds a notice; every request still reports its own failure.
import { $ } from './dom.js';

export function watch() {
  const sync = () => {
    $('#offline').textContent = navigator.onLine === false ? "You are offline. Changes won't save until the connection is back." : '';
  };
  addEventListener('online', sync);
  addEventListener('offline', sync);
  sync();
}
