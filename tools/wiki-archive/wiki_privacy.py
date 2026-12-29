"""Mask diagnostics only. Never rewrite archived content or full-text query results."""
import argparse
import os
from pathlib import PureWindowsPath
import re


def diagnostic(error):
    """Remove secrets before truncation or JSON serialization."""
    if isinstance(error, OSError):
        code = getattr(error, 'code', None) or error.errno
        return type(error).__name__ + (f' ({code})' if isinstance(code, int) else '')
    text = str(error)
    for name in ('HUIJI_API_KEY', 'GTNH_WIKI_DUMP_URL'):
        value = os.environ.get(name, '').strip()
        if value:
            text = text.replace(value, '[hidden]')
    # A signed URL, an absolute path or an authorization header may span whitespace.
    return re.sub(r'(?i)(?:https?://|file:/{2}|[a-z]:[\\/]|\\\\|//|/(?:users|home|tmp|mnt|var)/|'
                  r'\b(?:x-huiji-key|huiji_api_key|authorization|cookie|api[_-]?key|token|password)'
                  r"""["']?\s*[:=])[\s\S]*""", '[hidden]', text)


class Parser(argparse.ArgumentParser):
    # Our static usage hints contain no argument values.
    usage_error = argparse.ArgumentParser.error

    def error(self, message):
        # argparse echoes unknown flags, bare secrets and invalid option values.
        super().error('参数无效，请使用 --help 查看用法。')


def summary(data):
    """Hide host directories on the console, keeping the actual paths for Python callers."""
    result = dict(data)
    for field in ('output', 'preserved_local_copy', 'report', 'directory'):
        if field in result:
            result[field] = PureWindowsPath(result[field]).name
    if isinstance(result.get('latest'), dict):
        result['latest'] = summary(result['latest'])
    return result
