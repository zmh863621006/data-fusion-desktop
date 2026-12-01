type ConsoleMethod = 'log' | 'info' | 'debug' | 'warn' | 'error';
type ConsoleTarget = Pick<Console, ConsoleMethod>;
interface ErrorStream {
  on(event:'error', listener:(error:Error)=>void):unknown;
  removeListener(event:'error', listener:(error:Error)=>void):unknown;
}
const installations=new WeakMap<ConsoleTarget,()=>void>();
const brokenPipe=(error:unknown)=>Boolean(error&&typeof error==='object'&&(error as NodeJS.ErrnoException).code==='EPIPE');

/** A closed launcher console is not a business failure. Other errors retain normal error handling. */
export function installConsolePipeProtection(options:{
  stdout?:ErrorStream;stderr?:ErrorStream;console?:ConsoleTarget;onBrokenPipe?:()=>void;
}={}):()=>void {
  const target=options.console??console,existing=installations.get(target);
  if(existing)return existing;
  const output=options.stdout??process.stdout,errors=options.stderr??process.stderr;
  const broken=new Set<ErrorStream>();
  const markBroken=(stream:ErrorStream)=>{
    if(broken.has(stream))return;
    broken.add(stream);options.onBrokenPipe?.();
  };
  const outputError=(error:Error)=>{if(!brokenPipe(error))throw error;markBroken(output);};
  const errorError=(error:Error)=>{if(!brokenPipe(error))throw error;markBroken(errors);};
  output.on('error',outputError);errors.on('error',errorError);
  const originals=new Map<ConsoleMethod,ConsoleTarget[ConsoleMethod]>();
  const replacements=new Map<ConsoleMethod,ConsoleTarget[ConsoleMethod]>();
  for(const method of ['log','info','debug','warn','error'] as const){
    const original=target[method],stream=method==='warn'||method==='error'?errors:output;
    const replacement=(...values:unknown[])=>{
      if(broken.has(stream))return;
      try{original.apply(target,values);}catch(error){if(!brokenPipe(error))throw error;markBroken(stream);}
    };
    originals.set(method,original);replacements.set(method,replacement);target[method]=replacement;
  }
  const dispose=()=>{
    output.removeListener('error',outputError);errors.removeListener('error',errorError);
    for(const [method,replacement]of replacements)if(target[method]===replacement)target[method]=originals.get(method)!;
    installations.delete(target);
  };
  installations.set(target,dispose);return dispose;
}
