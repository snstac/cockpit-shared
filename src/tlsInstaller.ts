/*
 * Copyright Sensors & Signals LLC https://www.snstac.com/
 * Keep this source-only package usable without a custom esbuild loader.
 * The offline installer tests execute this exact string.
 */
export const installScript = String.raw`"""Run via Cockpit with the upload on stdin, never in command arguments."""
import fcntl
import grp
import json
import os
import shutil
import ssl
import sys
import tempfile
from pathlib import Path

NAMES = {"cert": "client.crt", "key": "client.key", "ca": "ca.crt"}


class RollbackError(OSError):
    """Recovery copies must be retained for the administrator."""


def check_ancestors(directory):
    if not directory.is_absolute() or ".." in directory.parts or len(directory.parts) < 4:
        raise ValueError("Expected an absolute service TLS directory")
    for folder in reversed(directory.parents):
        if folder == directory.parent and not folder.exists():
            continue
        info = folder.lstat()
        if folder.is_symlink() or not folder.is_dir() or info.st_uid != os.geteuid() or info.st_mode & 0o022:
            raise ValueError(f"Unsafe ownership or permissions on {folder}")


def install(upload, directory, gid):
    # Never follow a pre-existing symlink or stage in a writable directory.
    owner = os.geteuid()
    for folder in (directory.parent, directory):
        if not folder.exists():
            folder.mkdir(mode=0o750)
            os.chown(folder, owner, gid)
        info = folder.lstat()
        if folder.is_symlink() or not folder.is_dir() or info.st_uid != owner or info.st_mode & 0o022:
            raise ValueError(f"Unsafe ownership or permissions on {folder}")
        if folder == directory.parent and not (info.st_mode & 1 or (info.st_gid == gid and info.st_mode & 0o010)):
            raise ValueError(f"The service group needs search permission on {folder}")
    os.chown(directory, owner, gid)
    directory.chmod(0o750)

    # Serialize rotations, including verification against an installed peer.
    lock = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX)
        tmp = Path(tempfile.mkdtemp(dir=directory))
        try:
            stage_and_replace(upload, directory, gid, tmp)
        except RollbackError:
            # Never delete the last backup if the filesystem also refused rollback.
            raise
        except Exception:
            shutil.rmtree(tmp)
            raise
        else:
            shutil.rmtree(tmp)
    finally:
        os.close(lock)


def stage_and_replace(upload, directory, gid, tmp):
    owner = os.geteuid()
    staged = {}
    for kind, name in NAMES.items():
        if kind not in upload:
            continue
        dest = directory / name
        path = tmp / name
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        with os.fdopen(fd, "w", encoding="ascii") as output:
            output.write(upload[kind])
        os.chown(path, owner, gid)
        path.chmod(0o640)
        staged[dest] = path
        if kind != "key":
            # Parse every certificate, not just the first one in a bundle.
            blocks = upload[kind].split("-----END CERTIFICATE-----")
            if len(blocks) < 2 or blocks[-1].strip():
                raise ValueError(f"Invalid PEM data in {name}")
            for block in blocks[:-1]:
                try:
                    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
                    context.load_verify_locations(cadata=block.strip() + "\n-----END CERTIFICATE-----\n")
                except ssl.SSLError:
                    raise ValueError(f"Invalid certificate in {name}") from None

    cert = directory / NAMES["cert"]
    key = directory / NAMES["key"]
    if key in staged or cert in staged:
        if cert.is_symlink() or key.is_symlink():
            raise ValueError("Client credentials must not be symbolic links.")
        if not staged.get(cert, cert).is_file() or not staged.get(key, key).is_file():
            raise ValueError("Select the matching client certificate and key.")
        try:
            context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
            context.load_cert_chain(staged.get(cert, cert), staged.get(key, key),
                                    password=upload.get("password", ""))
        except ssl.SSLError:
            raise ValueError("Check the client certificate, matching key and key password.") from None

    # Back up before publishing. Each rename is atomic on this filesystem.
    backups = {}
    for dest in staged:
        if dest.is_symlink() or (dest.exists() and not dest.is_file()):
            raise ValueError(f"Not a regular file: {dest}")
        if dest.exists():
            backups[dest] = tmp / (dest.name + ".bak")
            os.link(dest, backups[dest])
    installed = []
    try:
        for dest, path in staged.items():
            path.replace(dest)
            installed.append(dest)
    except OSError:
        failed = []
        for dest in reversed(installed):
            try:
                if dest in backups:
                    backups[dest].replace(dest)
                else:
                    dest.unlink()
            except OSError:
                failed.append(dest.name)
        if failed:
            raise RollbackError(f"Restore {', '.join(failed)} manually; backups retained in {tmp}")
        raise


if __name__ == "__main__":
    if os.geteuid() != 0:
        sys.exit("Administrator access is required to install TLS files.")
    try:
        upload = json.load(sys.stdin)
        directory = Path(sys.argv[1])
        check_ancestors(directory)
        install(upload, directory, grp.getgrnam(sys.argv[2]).gr_gid)
    except KeyError:
        sys.exit("Missing TLS service group. Check the service installation.")
    except (OSError, ValueError) as exc:
        sys.exit(str(exc))
`;
