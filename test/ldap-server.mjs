// Test-Verzeichnis im AD-Stil
import ldap from 'ldapjs';
const BASE = 'dc=firma,dc=local';
const G_USERS = 'cn=GG_Mail,ou=Gruppen,dc=firma,dc=local', G_ADMINS = 'cn=GG_MailAdmins,ou=Gruppen,dc=firma,dc=local';
const users = {
  'cn=svc-mail,ou=Dienst,dc=firma,dc=local': { pw: 'svcpass', attrs: { objectClass: ['user'], sAMAccountName: 'svc-mail' } },
  'cn=Erika Muster,ou=Benutzer,dc=firma,dc=local': { pw: 'Erika!2026', attrs: { objectClass: ['user'], objectCategory: 'person', sAMAccountName: 'emuster', userPrincipalName: 'emuster@firma.local', displayName: 'Erika Muster', mail: 'erika@firma.local', memberOf: [G_USERS], userAccountControl: '512' } },
  'cn=Adam Admin,ou=Benutzer,dc=firma,dc=local': { pw: 'Admin!2026', attrs: { objectClass: ['user'], objectCategory: 'person', sAMAccountName: 'aadmin', userPrincipalName: 'aadmin@firma.local', displayName: 'Adam Admin', mail: 'adam@firma.local', memberOf: [G_USERS, G_ADMINS], userAccountControl: '512' } },
  'cn=Otto Fremd,ou=Benutzer,dc=firma,dc=local': { pw: 'Otto!2026', attrs: { objectClass: ['user'], objectCategory: 'person', sAMAccountName: 'ofremd', displayName: 'Otto Fremd', memberOf: [], userAccountControl: '512' } },
  'cn=Dora Deaktiviert,ou=Benutzer,dc=firma,dc=local': { pw: 'Dora!2026', attrs: { objectClass: ['user'], objectCategory: 'person', sAMAccountName: 'ddeak', displayName: 'Dora D', memberOf: [G_USERS], userAccountControl: '514' } },
};
const server = ldap.createServer();
server.bind(BASE, (req, res, next) => {
  const dn = req.dn.toString().replace(/\s/g, '').toLowerCase();
  const u = Object.entries(users).find(([k]) => k.replace(/\s/g, '').toLowerCase() === dn);
  if (!u || u[1].pw !== req.credentials) return next(new ldap.InvalidCredentialsError());
  res.end(); return next();
});
server.search(BASE, (req, res, next) => {
  res.attributes = ['*'];
  for (const [dn, u] of Object.entries(users)) {
    const lc = Object.fromEntries(Object.entries(u.attrs).map(([k, v]) => [k.toLowerCase(), v]));
    const entry = { dn, attributes: u.attrs };
    if (req.dn.toString().replace(/\s/g,'').toLowerCase() !== BASE && req.scope === 'base' && dn.toLowerCase() !== req.dn.toString().toLowerCase()) continue;
    try { if (req.filter.matches(u.attrs)) res.send(entry, true); } catch {}
  }
  if (req.scope === 'base' && req.dn.toString().replace(/\s/g,'').toLowerCase() === BASE) res.send({ dn: BASE, attributes: { objectClass: ['domain'] } });
  res.end();
});
server.listen(1389, '127.0.0.1', () => console.log('LDAP auf 1389'));
