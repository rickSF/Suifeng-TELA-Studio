// Called by sign-cloud-catalog.ps1. Do not run the key generation pipe by hand.
const fs = require('node:fs')
const c = require('node:crypto')
const [action, expected, input, output] = process.argv.slice(2)
const pub = key => Buffer.from(c.createPublicKey(key).export({format:'jwk'}).x, 'base64url').toString('base64')
if (action === 'init' && !process.stdout.isTTY) {
  const { privateKey } = c.generateKeyPairSync('ed25519')
  process.stdout.write(JSON.stringify({pub:pub(privateKey),pkcs8:privateKey.export({format:'der',type:'pkcs8'}).toString('base64')}))
} else if (action === 'sign') {
  const key = c.createPrivateKey({key:Buffer.from(fs.readFileSync(0,'ascii').trim(),'base64'),type:'pkcs8',format:'der'})
  if (pub(key) !== expected) throw Error('Unexpected signing identity')
  const src = JSON.parse(fs.readFileSync(input,'utf8').replace(/^\uFEFF/,''))
  if (src.schema !== 'suifeng.cloud.v1' || !Number.isSafeInteger(src.serial) || src.serial < 1 ||
      !Array.isArray(src.entries) || src.expiresAt * 1000 <= Date.now()) throw Error('Invalid document')
  const data = Buffer.from(JSON.stringify(src))
  const signature = c.sign(null,data,key).toString('base64')
  fs.writeFileSync(output,JSON.stringify({payload:data.toString('base64'),signature})+'\n',{flag:'wx'})
  console.log('Signed revision',src.serial,'entries',src.entries.length)
} else process.exit(2)
