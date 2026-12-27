/** @file Creates the initial administrator in the user supertype. */
'use strict';
const bcrypt=require('bcryptjs');
async function initAdmin(db,adminName,adminPassword,adminDisplayName){
 const login=String(adminName||'').trim();
 if(!login||!adminPassword){console.warn('[db] ADMIN_NAME/ADMIN_PASSWORD missing; initial administrator not created.');return;}
 const found=await db.query("SELECT id FROM users WHERE role='admin' AND deleted_at IS NULL LIMIT 1");
 if(found.rows.length)return;
 const hash=await bcrypt.hash(adminPassword,10);
 const display=String(adminDisplayName||login).trim();
 await db.query("INSERT INTO users(role,login,password_hash,last_name) VALUES('admin',$1,$2,$3) ON CONFLICT (lower(login)) WHERE deleted_at IS NULL DO NOTHING",[login,hash,display]);
 const verify=await db.query("SELECT id FROM users WHERE role='admin' AND deleted_at IS NULL LIMIT 1");
 if(!verify.rows.length)throw new Error('Failed to create initial administrator');
 console.log('[db] Initial administrator created.');
}
module.exports={initAdmin};
