// A Vitest setup file: a test that opens a connection outside this machine fails the run and names the host.
// The error is thrown on its own, because product code catches a failed read and the test would still pass.
import net from 'node:net';

const LOCAL = /^(?:localhost|127\.[\d.]+|::1|0\.0\.0\.0|::)$/;
const connect = net.Socket.prototype.connect;

net.Socket.prototype.connect = function (...args) {
  // net.connect passes its normalized arguments as one array.
  const [options, host] = Array.isArray(args[0]) ? args[0] : args;
  const target = typeof options === 'object' ? !options.path && options.host : typeof host === 'string' && host;
  if (target && !LOCAL.test(target)) {
    const error = new Error(`A test tried to reach ${target}. Answer the request from a fixture.`);
    queueMicrotask(() => {
      throw error;
    });
    return this.destroy(error);
  }
  return connect.apply(this, args);
};
