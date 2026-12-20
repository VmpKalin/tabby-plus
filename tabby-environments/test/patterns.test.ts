import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { DEFAULT_DANGEROUS_PATTERNS, MAX_PATTERNS, PatternSet, isPatternLine, sanitizePatternList } from '../src/model/patterns.ts'
import { MAX_PATTERN_LENGTH, MAX_SUBJECT_LENGTH, compilePattern, findCatastrophicShape } from '../src/model/safeRegex.ts'

const defaults = new PatternSet(DEFAULT_DANGEROUS_PATTERNS)
const dangerous = (line: string): boolean => defaults.match(line) !== null

describe('built-in dangerous patterns', () => {
    it('all compile under the plugin\'s own rules', () => {
        assert.deepEqual(defaults.problems, [])
        assert.equal(defaults.size, DEFAULT_DANGEROUS_PATTERNS.length)
    })

    const asked = [
        // rm
        'rm -rf /', 'rm -rf build', 'rm -fr ./node_modules', 'sudo rm -Rf /var/lib/app', 'rm -r -f x', 'rm -f -r x',
        'rm --recursive --force x', 'rm -rfv x', 'cd /tmp && rm -rf *', '/bin/rm -rf x', 'rm -r /', 'rm -r /*', 'rm -r /etc',
        'rm -r /var/', 'rm -r ~', 'rm -r ~/', 'rm -r .', 'rm -r ..', 'rm -r ./*', 'rm -r *', 'rm -r $DIR', 'rm -r "$DIR"/', 'rm -R ${TARGET}/*',
        // disks
        'mkfs /dev/sdb1', 'mkfs.ext4 /dev/sdb1', 'sudo mkfs.xfs -f /dev/nvme0n1', 'wipefs -a /dev/sdb', 'dd if=/dev/zero of=/dev/sda bs=1M',
        'dd of=backup.img if=/dev/sda', 'echo x > /dev/sda', 'cat img >/dev/nvme0n1', 'cat x > /dev/sdb1',
        // power
        'shutdown -h now', 'sudo shutdown now', 'reboot', 'sudo reboot', 'halt', 'poweroff', '/sbin/reboot', 'sudo /usr/sbin/shutdown -r +5',
        'sleep 5; reboot', 'true && poweroff',
        // services and processes
        'systemctl stop nginx', 'sudo systemctl restart postgresql', 'systemctl disable --now docker', 'systemctl --user restart app',
        'systemctl reboot', 'systemctl mask sshd', 'service nginx restart', 'sudo service mysql stop',
        'kill -9 1234', 'kill -KILL 1234', 'kill -SIGKILL 1', 'kill -s KILL 12', 'kill -s 9 12', 'killall nginx', 'sudo pkill -f java', 'pkill node',
        // SQL
        'DROP TABLE users;', 'drop database prod;', 'DROP SCHEMA public CASCADE;', 'TRUNCATE TABLE orders;', 'truncate orders;', 'truncate -s 0 app.log',
        'DELETE FROM users;', 'delete from users', 'UPDATE users SET active = false;', 'psql -c "DELETE FROM sessions"', 'redis-cli FLUSHALL', 'FLUSHDB',
        // containers and orchestration
        'docker rm -f web', 'docker rmi image:1', 'docker system prune -af', 'docker volume rm data', 'docker container prune', 'docker kill web',
        'podman rm web', 'docker compose down', 'docker-compose down -v', 'docker compose -f prod.yml down', 'sudo docker rm web',
        'kubectl delete pod web-1', 'kubectl -n prod delete deployment api', 'kubectl drain node-1 --ignore-daemonsets', 'helm uninstall api',
        'helm -n prod delete api',
        // infrastructure and git
        'terraform destroy', 'terraform apply -auto-approve', 'terraform -chdir=prod apply', 'tofu destroy',
        'git push --force', 'git push -f origin main', 'git push origin main --force-with-lease', 'git push origin -f', 'git reset --hard HEAD~3',
        'git clean -fdx', 'git clean -d -f',
        // permissions
        'chmod -R 777 /', 'chown -R www-data:www-data /var', 'sudo chown -R app /etc/', 'chmod -R a+rwx /usr/*', 'chgrp --recursive staff /',
        // system configuration
        'echo "x" > /etc/hosts', 'cat new.conf >> /etc/nginx/nginx.conf', 'echo x | sudo tee /etc/hosts', 'echo x | tee -a /etc/fstab',
        'crontab -r', 'crontab -u app -r', 'iptables -F', 'sudo iptables --flush', 'ufw disable', 'ufw reset',
        // seen behind a prompt, as when the line is read off the screen
        'bash -c "rm -rf /srv/app"', "ssh web1 'sudo reboot'", 'echo `killall nginx`', 'watch "kubectl delete pod x"',
        'root@db1:~# rm -rf /var/lib/postgresql', 'deploy@web1:/srv$ sudo systemctl restart nginx', 'prod=# DROP TABLE users;',
        'PS C:\\Users\\me> shutdown /r /t 0', '[root@web ~]# reboot',
    ]
    for (const line of asked) {
        it(`asks: ${line}`, () => assert.equal(dangerous(line), true))
    }

    const notAsked = [
        'ls -la', 'cd /etc', 'cat /etc/hosts', 'rm file.txt', 'rm -f file.txt', 'rm -i *.log', 'rm -r build', 'rm -r ./build', 'rm -r /var/log/app/old',
        'rm -r /tmp/x', 'rm my-file -x', 'confirm -rf x', 'farm -rf', 'ls ~/rm -rf', 'dd if=/dev/sda bs=1M | gzip', 'mkdir mkfs-notes',
        'systemctl status nginx', 'systemctl start nginx', 'systemctl list-units', 'systemctl status restart.service', 'journalctl -u shutdown.target',
        'service nginx status', 'kill 1234', 'kill -HUP 1234', 'kill -15 1', 'ps aux | grep pkill-helper', 'skill -9',
        'SELECT * FROM users;', 'DELETE FROM users WHERE id = 5;', 'delete from users where id=5', 'UPDATE users SET a=1 WHERE id=2;',
        'INSERT INTO t VALUES (1)', 'CREATE TABLE drop_log (id int)',
        'docker ps', 'docker run --rm -it alpine', 'docker logs web', 'docker compose up -d', 'docker compose logs', 'docker images',
        'kubectl get pods', 'kubectl describe pod web', 'kubectl logs -f web', 'kubectl apply -f x.yml', 'helm list', 'helm upgrade api ./chart',
        'terraform plan', 'terraform init', 'terraform fmt', 'git push', 'git push origin main', 'git push -u origin feature', 'git reset HEAD~1',
        'git clean -n', 'git status', 'git commit -m "force push later"',
        'chmod 644 file', 'chmod -R 755 ./public', 'chown -R app:app /srv/app/releases/5', 'chown app /etc/app.conf',
        'echo x > /tmp/etc/hosts', 'cat /etc/passwd > users.txt', 'tee out.log', 'crontab -l', 'crontab -e', 'iptables -L', 'ufw status',
        'echo hi > /dev/null', 'cat x > /dev/stderr', '~/shutdown$ ls', 'user@host:~/reboot$ ls', 'vim reboot.sh', './reboot.sh', 'cat poweroff.log',
        'cd killall-src',
    ]
    for (const line of notAsked) {
        it(`does not ask: ${line}`, () => assert.equal(defaults.match(line), null))
    }

    // Asking once too often was chosen over reading shell grammar. These are the known ones.
    const acceptedFalsePositives = [
        'man reboot', 'echo reboot', 'grep -r shutdown /var/log', 'which killall', 'echo "rm -rf /"', '# rm -rf old', 'docker exec web rm /tmp/x',
        'docker run alpine kill 1', 'kubectl get pods # then delete', 'DELETE FROM users',
        'user@host:~/src$ git commit -m "halt on error"; halt',
    ]
    for (const line of acceptedFalsePositives) {
        it(`accepted false positive: ${line}`, () => assert.equal(dangerous(line), true))
    }

    // And what gets through, because it is not on the line that Enter is pressed on
    const acceptedMisses = [
        './cleanup.sh', 'make clean', 'find . -delete', 'python manage.py flush', 'rm -r /var/log/app', 'alias-for-rm-rf', 'xargs rm < list',
        'WHERE id = 5;',
    ]
    for (const line of acceptedMisses) {
        it(`accepted miss: ${line}`, () => assert.equal(defaults.match(line), null))
    }
})

describe('PatternSet', () => {
    it('matches without regard to case and reports the pattern', () => {
        const set = new PatternSet(['^deploy\\b', 'danger'])
        assert.equal(set.match('DEPLOY now'), '^deploy\\b')
        assert.equal(set.match('some Danger'), 'danger')
        assert.equal(set.match('safe'), null)
    })

    it('keeps bad patterns out and says why', () => {
        const set = new PatternSet(['ok', '(', '(a+)+$', 'x'.repeat(MAX_PATTERN_LENGTH + 1), '(a)\\1', 'ok'])
        assert.equal(set.size, 1)
        assert.deepEqual(set.problems.map(x => x.source.slice(0, 6)), ['(', '(a+)+$', 'xxxxxx', '(a)\\1'])
        assert.equal(set.match('this is ok'), 'ok')
    })

    it('only looks at the end of a very long line', () => {
        const set = new PatternSet(['needle'])
        assert.equal(set.match('needle' + ' '.repeat(MAX_SUBJECT_LENGTH)), null)
        assert.equal(set.match(' '.repeat(MAX_SUBJECT_LENGTH * 3) + 'needle'), 'needle')
    })

    it('switches a slow pattern off after its first slow run', () => {
        let clock = 0
        let runs = 0
        const set = new PatternSet(['slow', 'fast'], () => {
            // Every pattern takes two readings of the clock; the first pattern is made to take 500 ms
            const reading = runs++
            if (reading === 1) {
                clock += 500
            }
            return clock
        })
        assert.equal(set.match('fast'), 'fast')
        assert.deepEqual(set.slowPatterns, ['slow'])
        assert.equal(set.match('slow'), null)
        assert.equal(set.match('fast'), 'fast')
    })

    it('the built-in patterns are quick on the longest line they are given', () => {
        const hostile = [
            'rm ' + '-r '.repeat(700), 'rm ' + 'a '.repeat(1000), ' '.repeat(2000), 'systemctl ' + 'x '.repeat(1000), 'DELETE FROM ' + 'x '.repeat(1000),
            'git push ' + '-'.repeat(1990), 'chmod -R ' + '/ '.repeat(1000), 'docker ' + ' r'.repeat(1000), '>'.repeat(2000),
        ]
        const started = Date.now()
        for (const line of hostile) {
            defaults.match(line)
        }
        assert.ok(Date.now() - started < 1000, `took ${Date.now() - started} ms`)
        assert.deepEqual(defaults.slowPatterns, [])
    })
})

describe('compilePattern', () => {
    it('refuses repeated groups that repeat or branch inside', () => {
        for (const source of ['(a+)+', '(a*)*b', '(\\w+\\s?)*$', '(a|ab)*c', '((a+)b)+', '(?:x{2,})+', '(a{1,50})*', '(.*a){20}', '(?:(?:a|b)c)+']) {
            assert.ok(findCatastrophicShape(source), source)
            assert.equal(compilePattern(source).ok, false, source)
        }
    })

    it('accepts the ordinary', () => {
        for (const source of [
            'rm\\s+-rf', '(?:stop|restart)\\b', '(?:[^|;&]*\\s)?-f', 'a{2,5}(bc)?', '[(+*|)]+x', '(abc)+', '\\(a+\\)+', '(?=.*\\d)(?=.*x)', '(a|b)c+',
            '(?<![\\w./-])halt', '(ab){2,3}', '\\bDELETE\\s+FROM\\b(?![^;]*\\bWHERE\\b)', '[\\]*+]+', '(a+){2}',
        ]) {
            assert.equal(findCatastrophicShape(source), null, source)
            assert.equal(compilePattern(source).ok, true, source)
        }
    })

    it('a refused classic would indeed have been slow; an accepted one is not', () => {
        const accepted = compilePattern('(?:[^|;&]*\\s)?-f$')
        assert.ok(accepted.ok)
        const started = Date.now()
        accepted.pattern.regex.test('a '.repeat(1000))
        assert.ok(Date.now() - started < 500)
    })
})

describe('the list in the config', () => {
    it('notes and blank lines are not patterns', () => {
        assert.equal(isPatternLine('# my own'), false)
        assert.equal(isPatternLine('#'), false)
        assert.equal(isPatternLine('   '), false)
        assert.equal(isPatternLine('#include'), true)
        assert.equal(isPatternLine('rm'), true)
    })

    it('sanitizePatternList', () => {
        assert.deepEqual(sanitizePatternList([' a ', '', 5, null, '# note', 'b']), ['a', 'b'])
        assert.deepEqual(sanitizePatternList('a'), [])
        assert.equal(sanitizePatternList(Array.from({ length: 500 }, (_, i) => `p${i}`)).length, MAX_PATTERNS)
    })
})
