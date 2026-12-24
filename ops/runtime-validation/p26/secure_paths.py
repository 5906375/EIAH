"""Validação de um componente de caminho POSIX, sem acesso ao sistema de arquivos."""


class PathSafetyError(RuntimeError):
    pass


def check(ok, code):
    if not ok:
        raise PathSafetyError(code)


def component(name):
    check(
        isinstance(name, str) and name not in ("", ".", "..")
        and "/" not in name and "\0" not in name,
        "UNSAFE_PATH_COMPONENT",
    )
    return name
