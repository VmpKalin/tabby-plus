"""Keyboard-interactive test server that sends SEVERAL prompts in ONE round.

OpenSSH + PAM normally asks one question per round, so this covers the
"multiple prompts in a single round" case: round 1 asks for a password and a
token together (the second is echoed), round 2 asks one confirmation question.

TEST ONLY. Credentials: user "multi", password "multi-pass", token "123456", confirm "yes".
"""
import asyncio
import asyncssh

USER, PASSWORD, TOKEN = "multi", "multi-pass", "123456"


class Server(asyncssh.SSHServer):
    def __init__(self):
        self._round = 0

    def begin_auth(self, username):
        return True

    def public_key_auth_supported(self):
        return False

    def password_auth_supported(self):
        return False

    def kbdint_auth_supported(self):
        return True

    def get_kbdint_challenge(self, username, lang, submethods):
        self._round = 1
        return ("Lab login", "Two answers are required in this round.", "en-US",
                [("Password: ", False), ("Token (echoed): ", True)])

    def validate_kbdint_response(self, username, responses):
        if self._round == 1:
            if username == USER and list(responses) == [PASSWORD, TOKEN]:
                self._round = 2
                return ("Confirm", "", "en-US", [("Type yes to continue: ", True)])
            return False
        return list(responses) == ["yes"]


async def handle(process):
    process.stdout.write("kbd-multi lab host: authentication succeeded.\r\n")
    process.exit(0)


async def main():
    await asyncssh.create_server(Server, "", 22, server_host_keys=["/srv/host_key"], process_factory=handle)
    await asyncio.Event().wait()


asyncio.run(main())
