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
        ['10.0.0.1', '10.0.0.1'], ['Build', '10.0.0.2'], ['db1', '10.0.0.3'], ['web.example.com', 'web.example.com'],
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

test('plain lists: only the first word is the name, the rest never shows up', () => {
    const secret = 'hunter2-S3cret'
    const { hosts, warnings } = parseList([
        `root@10.0.0.1 web1 ${secret} extra`, `10.0.0.2:22 admin ${secret}`, `db2 admin@10.0.0.3 ${secret} more words`, `10.0.0.4 mail P@ss:${secret}!`,
    ].join('\n'))
    assert.deepEqual(brief(hosts), [['web1', '10.0.0.1'], ['admin', '10.0.0.2'], ['db2', '10.0.0.3'], ['mail', '10.0.0.4']])
    // an /etc/hosts line keeps other host names as aliases, but nothing that cannot be one
    assert.deepEqual(hosts[3].aliases, [])
    assert.deepEqual(warnings, ['2 lines have more than a name next to the address; only the first word is used as the name'])
    assert.ok(!JSON.stringify({ hosts, warnings }).includes(secret))
})

test('names lose control and invisible formatting characters', () => {
    const { hosts } = parseList('10.0.0.1 we\u001b[31mb\u202e1\u200b\n10.0.0.2 \u202e\n')
    assert.deepEqual(brief(hosts), [['we[31mb1', '10.0.0.1'], ['10.0.0.2', '10.0.0.2']])
    const yaml = parseAnsibleYaml('all:\n  hosts:\n    "w\\u202Eeb\\e":\n      ansible_host: 10.0.0.1\n  children:\n    "g\\u200B1":\n      hosts:\n        "w\\u202Eeb\\e":\n')
    assert.deepEqual(brief(yaml.hosts), [['web', '10.0.0.1']])
    assert.deepEqual(yaml.hosts[0].groups, ['g1'])
})

test('ansible: addresses and users are checked as in plain lists', () => {
    const { hosts, warnings } = parseAnsibleIni([
        'ok ansible_host=10.0.0.1 ansible_user=deploy',
        'opt ansible_host=-oProxyCommand=calc',
        'path ansible_host=/etc/passwd',
        'spaced ansible_host="10.0.0.1 -v"',
        'dash ansible_host=10.0.0.2 ansible_user=-root',
        'at ansible_host=10.0.0.3 ansible_user=a@b',
        '-oProxyCommand=calc',
        'not/a/host',
        'unc ansible_host=10.0.0.4 ansible_ssh_private_key_file=//evil/share/key',
        'unc2 ansible_host=10.0.0.5 ansible_ssh_private_key_file=\\\\evil\\share\\key',
        'jump ansible_host=10.0.0.6 ansible_ssh_common_args="-J $(calc)@bastion"',
        'v6 ansible_host=2001:db8::1',
    ].join('\n'))
    assert.deepEqual(brief(hosts), [['ok', '10.0.0.1'], ['unc', '10.0.0.4'], ['unc2', '10.0.0.5'], ['jump', '10.0.0.6'], ['v6', '2001:db8::1']])
    assert.ok(hosts.every(x => x.privateKey === undefined && x.jump === undefined))
    assert.deepEqual(warnings, [
        'opt: ansible_host is not a host name or an IP address, skipped',
        'path: ansible_host is not a host name or an IP address, skipped',
        'spaced: ansible_host is not a host name or an IP address, skipped',
        'dash: ansible_user is not a user name, skipped',
        'at: ansible_user is not a user name, skipped',
        'unc: a private key on a network path is not used',
        'unc2: a private key on a network path is not used',
        'jump: the ProxyJump in the SSH arguments is not a list of hosts and was ignored',
        '2 entries have no host name or IP address and were skipped',
    ])
    // the values themselves are not repeated
    assert.ok(!warnings.join().includes('calc') && !warnings.join().includes('evil'))
})

const within = (ms: number, run: () => void): void => {
    const start = Date.now()
    run()
    assert.ok(Date.now() - start < ms, `took ${Date.now() - start} ms`)
}

test('ansible yaml: aliases that multiply are cut off', () => {
    const lines = ['l0: &l0', '  hosts:', '    h1:']
    for (let i = 1; i <= 30; i++) {
        lines.push(`l${i}: &l${i}`, '  children:', `    a${i}: *l${i - 1}`, `    b${i}: *l${i - 1}`)
    }
    within(5000, () => {
        const { hosts, warnings } = parseAnsibleYaml(lines.join('\n'))
        assert.deepEqual(brief(hosts), [['h1', 'h1']])
        assert.ok(warnings.some(x => x.includes('too much')))
    })
    // one big map of settings behind many aliases
    const vars = ['v: &v', ...Array.from({ length: 2000 }, (_, i) => `  k${i}: 1`), 'all:', '  hosts:', ...Array.from({ length: 4000 }, (_, i) => `    h${i}: *v`)]
    within(5000, () => assert.ok(parseAnsibleYaml(vars.join('\n')).warnings.some(x => x.includes('too much'))))
})

test('ansible ini: ranges on many lines are cut off', () => {
    const lines = Array.from({ length: 60000 }, (_, i) => `n${i}-[1:5000]`)
    within(5000, () => {
        const { hosts, warnings } = parseAnsibleIni(lines.join('\n'))
        assert.equal(hosts.length, MAX_HOSTS)
        assert.ok(warnings.some(x => x.includes('too much')))
    })
    assert.ok(expandRange('x[1:5000]', 10).length <= 10)
    assert.ok(expandRange('x[1:5000][1:5000]', 10).length <= 10)
    // a width, a length or a number of ranges no host name has is not expanded
    assert.deepEqual(expandRange(`x[${'0'.repeat(1000)}:9]`).length, 1)
    assert.deepEqual(expandRange('[1:2]'.repeat(5000)).length, 1)
    within(5000, () => parseAnsibleIni(`[g:vars]\nansible_user=a${' '.repeat(200000)}b\n`))
})

test('ansible ini: a long chain of :children neither overflows the stack nor takes forever', () => {
    const lines = ['[g0]', ...Array.from({ length: 3000 }, (_, i) => `h${i}`)]
    for (let i = 1; i <= 60000; i++) {
        lines.push(`[g${i}:children]`, `g${i - 1}`)
    }
    lines.push('[g60000:vars]', 'ansible_user=top', '[g0:vars]', 'ansible_user=own')
    within(10000, () => {
        const { hosts, warnings } = parseAnsibleIni(lines.join('\n'))
        assert.equal(hosts.length, 3000)
        assert.equal(hosts[0].user, 'own')
        assert.ok(warnings.some(x => x.includes('nested too far')))
    })
})

test('ansible: nested groups apply from the outermost in; a loop of groups is survived', () => {
    const nested = parseAnsibleIni('[a]\nh\n[b:children]\na\n[c:children]\nb\n[d:children]\na\n[c:vars]\nansible_port=3\nansible_user=c\n[b:vars]\nansible_port=2\n[d:vars]\nansible_user=d\n[a:vars]\nansible_port=1\n')
    assert.equal(nested.hosts[0].port, 1)
    // c and d are both outermost: the later name wins, as before
    assert.equal(nested.hosts[0].user, 'd')
    assert.deepEqual(nested.hosts[0].groups, ['a', 'b', 'd', 'c'])
    const loop = parseAnsibleIni('[a]\nh\n[b:children]\na\n[c:children]\nb\n[a:children]\nc\n')
    assert.deepEqual(loop.hosts[0].groups.sort(), ['a', 'b', 'c'])
})
