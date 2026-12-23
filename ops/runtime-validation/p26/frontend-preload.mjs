// P2.6 Vite process: only the local API is an authorized outbound TCP target.
import net from 'node:net';
const connect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
 const a=Array.isArray(args[0])?args[0]:args;
 const o=typeof a[0]==='object'?a[0]:{port:a[0],host:typeof a[1]==='string'?a[1]:'localhost'};
 if(o.path||o.host!=='127.0.0.1'||Number(o.port)!==8080)throw Object.assign(new Error('VALIDATION_FRONTEND_TCP_DENIED'),{code:'VALIDATION_FRONTEND_TCP_DENIED'});
 return connect.apply(this,args);
};
