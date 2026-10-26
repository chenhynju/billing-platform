import { createDecipheriv, createSign, createVerify, randomBytes } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';

export function rsaSign(message:string,key:string){return createSign('RSA-SHA256').update(message).sign(key,'base64');}
export function rsaVerify(message:string,signature:string,key:string){try{return createVerify('RSA-SHA256').update(message).verify(key,signature,'base64');}catch{return false;}}
export function alipayCanonical(values:Record<string,string>){return Object.keys(values).filter(k=>k!=='sign'&&k!=='sign_type'&&values[k]!=='').sort().map(k=>`${k}=${values[k]}`).join('&');}
export function wechatAuthorization(method:string,path:string,body:string,v:Record<string,string>){
  const nonce=randomBytes(16).toString('hex'),timestamp=Math.floor(Date.now()/1000).toString();
  const signature=rsaSign(`${method}\n${path}\n${timestamp}\n${nonce}\n${body}\n`,v.WECHAT_PRIVATE_KEY);
  return `WECHATPAY2-SHA256-RSA2048 mchid="${v.WECHAT_MCH_ID}",nonce_str="${nonce}",timestamp="${timestamp}",serial_no="${v.WECHAT_SERIAL_NO}",signature="${signature}"`;
}
export function verifyWechat(body:string,headers:Record<string,any>,v:Record<string,string>){
  const timestamp=headers['wechatpay-timestamp'],nonce=headers['wechatpay-nonce'],signature=headers['wechatpay-signature'];
  if(typeof timestamp!=='string'||!/^\d+$/.test(timestamp)||Math.abs(Date.now()/1000-Number(timestamp))>300||typeof nonce!=='string'||typeof signature!=='string'||headers['wechatpay-serial']!==v.WECHAT_PLATFORM_KEY_ID||!rsaVerify(`${timestamp}\n${nonce}\n${body}\n`,signature,v.WECHAT_PLATFORM_PUBLIC_KEY))throw new UnauthorizedException('微信支付签名无效');
}
export function decryptWechat(resource:any,key:string){
  try{
    if(resource.algorithm!=='AEAD_AES_256_GCM')throw 0;
    const input=Buffer.from(resource.ciphertext,'base64'),decipher=createDecipheriv('aes-256-gcm',Buffer.from(key),Buffer.from(resource.nonce));
    decipher.setAuthTag(input.subarray(-16));decipher.setAAD(Buffer.from(resource.associated_data||''));
    return JSON.parse(Buffer.concat([decipher.update(input.subarray(0,-16)),decipher.final()]).toString('utf8'));
  }catch{throw new UnauthorizedException('微信通知解密失败');}
}
