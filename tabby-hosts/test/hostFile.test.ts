import { test } from 'node:test'
import * as assert from 'node:assert/strict'
import { MAX_HOSTS } from '../src/model/hosts'
import { detectFormat, parseAddress, parseList } from '../src/model/hostFile'
import { expandRange, parseAnsibleIni, parseAnsibleYaml } from '../src/model/ansible'

const brief = (hosts: any[]) => hosts.map(x => [x.name, x.address])

test('formats are recognised by content, YAML also by extension', () => {
    assert.equal(detectFormat('/x/config', '# c\nHost web\n  HostName 1.2.3.4'), 'ssh-config')
    assert.equal(detectFormat('/x/config', 'Include conf.d/*'), 'ssh-config')
    assert.equal(detectFormat('/etc/hosts', '127.0.0.1 localhost\n10.0.0.1 web'), 'list')
    assert.equal(detectFormat('/x/hosts', '[web]\nw1'), 'ansible-ini')
    assert.equal(detectFormat('/x/hosts', 'w1 ansible_host=10.0.0.1'), 'ansible-ini')
    assert.equal(detectFormat('/x/inv.yml', 'web:\n  hosts:\n    w1:'), 'ansible-yaml')
    assert.equal(detectFormat('/x/inv', 'all:\n  hosts:\n    w1:'), 'ansible-yaml')
    assert.equal(detectFormat('/x/empty', ''), 'list')
    // a bracketed IPv6 address with a port is not a section
    assert.equal(detectFormat('/x/list', '[2001:db8::1]:22'), 'list')
})

test('/etc/hosts: name, aliases; loopback, broadcast and block lists are left out', () => {
    const { hosts, warnings } = parseList([
        '##', '127.0.0.1\tlocalhost', '255.255.255.255 broadcasthost', '::1 localhost', 'fe80::1%lo0 localhost',
        '0.0.0.0 ads.example.com', '10.0.3.10  mon1 mon1.local # monitoring', '2001:db8::5 six', '',
    ].join('\r\n'))
    assert.deepEqual(brief(hosts), [['mon1', '10.0.3.10'], ['six', '2001:db8::5']])
    assert.deepEqual(hosts[0].aliases, ['mon1.local'])
    assert.deepEqual(warnings, [])
})

test('plain lists: user, port and a name on either side', () => {
    const { hosts, warnings } = parseList([
        '10.0.0.1', 'deploy@10.0.0.2:2222 Build server', 'db1, 10.0.0.3', 'web.example.com', 'bastion', '127.0.0.1:2203 lab', '[2001:db8::1]:2022', 'just some words',
    ].join('\n'))
    assert.deepEqual(brief(hosts), [
        ['10.0.0.1', '10.0.0.1'], ['Build server', '10.0.0.2'], ['db1', '10.0.0.3'], ['web.example.com', 'web.example.com'],
        ['bastion', 'bastion'], ['lab', '127.0.0.1'], ['2001:db8::1', '2001:db8::1'],
    ])
    assert.equal(hosts[1].user, 'deploy')
    assert.equal(hosts[1].port, 2222)
    assert.equal(hosts[6].port, 2022)
    assert.deepEqual(warnings, ['Line 8 has no address, skipped'])
})

test('repeated lines collapse, a repeated name with another address stays apart', () => {
    const { hosts } = parseList('10.0.0.1 web\n10.0.0.1 web\n10.0.0.2 web')
    assert.deepEqual(brief(hosts), [['web', '10.0.0.1'], ['web (10.0.0.2)', '10.0.0.2']])
})

test('addresses that could be taken for options or are malformed are refused', () => {
    for (const bad of ['-oProxyCommand=x', '-x@host', 'host:0', 'host:99999', 'a b', '[nonsense]:22', '@host', 'host/path']) {
        assert.equal(parseAddress(bad), null, bad)
    }
})

test('ranges', () => {
    assert.deepEqual(expandRange('web[08:10]'), ['web08', 'web09', 'web10'])
    assert.deepEqual(expandRange('db-[a:c].x'), ['db-a.x', 'db-b.x', 'db-c.x'])
    assert.deepEqual(expandRange('n[1:5:2]'), ['n1', 'n3', 'n5'])
    assert.deepEqual(expandRange('r[1:2]-[1:2]').length, 4)
    assert.ok(expandRange('x[0:99999999]').length <= MAX_HOSTS + 1)
})

const INI = `
lonely ansible_host=10.0.0.9
[web]
web[1:2] ansible_port=2222   # two of them
[db]
db1 ansible_host=10.0.1.1 ansible_user=postgres ansible_password="hunter2 x" ansible_ssh_private_key_file='~/.ssh/db key'
here ansible_connection=local
win ansible_connection=winrm
[prod:children]
web
db
[prod:vars]
ansible_user=deploy
ansible_ssh_common_args='-o StrictHostKeyChecking=no -o ProxyJump=admin@2.2.2.2:2200'
[all:vars]
ansible_user=root
`

test('Ansible INI: groups, inherited variables, jump host; no passwords', () => {
    const { hosts, warnings } = parseAnsibleIni(INI)
    const by = Object.fromEntries(hosts.map(x => [x.name, x]))
    assert.deepEqual(Object.keys(by), ['lonely', 'web1', 'web2', 'db1'])
    assert.deepEqual(by.lonely, { name: 'lonely', address: '10.0.0.9', user: 'root', aliases: [], groups: [] })
    assert.deepEqual(by.web1, { name: 'web1', address: 'web1', port: 2222, user: 'deploy', jump: 'admin@2.2.2.2:2200', aliases: [], groups: ['web', 'prod'] })
    assert.equal(by.db1.user, 'postgres')
    assert.equal(by.db1.privateKey, '~/.ssh/db key')
    assert.ok(!JSON.stringify(hosts).includes('hunter2'))
    assert.deepEqual(warnings, ['win: reached through "winrm", not SSH, skipped'])
})

test('Ansible INI: a group that contains itself does not hang', () => {
    assert.equal(parseAnsibleIni('[a]\nh1\n[a:children]\nb\n[b:children]\na').hosts.length, 1)
})

test('Ansible YAML: nested groups, vault values, templates', () => {
    const { hosts, warnings } = parseAnsibleYaml(`
all:
  vars: { ansible_user: deploy }
  hosts: { solo: }
  children:
    web:
      hosts:
        web[01:02]: { ansible_port: 2201 }
    db:
      vars:
        ansible_password: !vault |
          $ANSIBLE_VAULT;1.1
      hosts:
        db1: { ansible_host: 10.1.1.1, ansible_user: "{{ dbuser }}" }
`)
    assert.deepEqual(brief(hosts), [['solo', 'solo'], ['web01', 'web01'], ['web02', 'web02'], ['db1', '10.1.1.1']])
    assert.equal(hosts[1].port, 2201)
    assert.equal(hosts[1].user, 'deploy')
    assert.deepEqual(hosts[3].groups, ['db'])
    assert.equal(hosts[3].user, undefined)
    assert.deepEqual(warnings, ['db1: ansible_user is a template and was ignored'])
})

test('broken YAML is reported without quoting the file', () => {
    const { hosts, warnings } = parseAnsibleYaml('all:\n  hosts: {a: [secret\n')
    assert.equal(hosts.length, 0)
    assert.match(warnings[0], /^Not valid YAML/)
    assert.ok(!warnings[0].includes('secret'))
})
