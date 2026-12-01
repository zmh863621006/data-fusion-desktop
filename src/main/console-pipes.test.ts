import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { installConsolePipeProtection } from './console-pipes';

const pipeError=()=>Object.assign(new Error('broken pipe'),{code:'EPIPE'});
function fixture(){
  const stdout=new EventEmitter(),stderr=new EventEmitter();
  const console={log:vi.fn(),info:vi.fn(),debug:vi.fn(),warn:vi.fn(),error:vi.fn()};
  const originals={...console},onBrokenPipe=vi.fn();
  const dispose=installConsolePipeProtection({stdout,stderr,console,onBrokenPipe});
  return{stdout,stderr,console,originals,onBrokenPipe,dispose};
}
describe('launcher console pipe protection',()=>{
  it('handles an async closed stderr without stopping stdout, and stops writing the broken destination',()=>{
    const f=fixture();expect(()=>f.stderr.emit('error',pipeError())).not.toThrow();
    f.console.warn('still saved by the file logger');f.console.error('another message');f.console.log('stdout still works');
    expect(f.originals.warn).not.toHaveBeenCalled();expect(f.originals.error).not.toHaveBeenCalled();expect(f.originals.log).toHaveBeenCalledExactlyOnceWith('stdout still works');
    expect(f.onBrokenPipe).toHaveBeenCalledOnce();f.dispose();
  });
  it('handles synchronous EPIPE and attaches only one guard per console target',()=>{
    const f=fixture();f.originals.info.mockImplementation(()=>{throw pipeError();});
    expect(()=>f.console.info('first')).not.toThrow();f.console.info('second');
    expect(f.originals.info).toHaveBeenCalledOnce();expect(installConsolePipeProtection({stdout:f.stdout,stderr:f.stderr,console:f.console})).toBe(f.dispose);
    expect(f.stdout.listenerCount('error')).toBe(1);f.dispose();expect(f.stdout.listenerCount('error')).toBe(0);expect(f.console.info).toBe(f.originals.info);
  });
  it('does not swallow other stream errors or unrelated console exceptions',()=>{
    const f=fixture(),streamError=Object.assign(new Error('disk or runtime failure'),{code:'EIO'}),bug=new TypeError('fixture bug');
    expect(()=>f.stderr.emit('error',streamError)).toThrow(streamError);
    f.originals.warn.mockImplementation(()=>{throw bug;});expect(()=>f.console.warn('unexpected')).toThrow(bug);expect(f.onBrokenPipe).not.toHaveBeenCalled();f.dispose();
  });
});
