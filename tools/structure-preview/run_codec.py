"""Private HTML payload, shared with model.js. Structure/project files still use boxes."""
import base64
import gzip
import struct


def encode_runs(rows, lo, hi, *, wide=False):
    """Check sorted Z intervals and merge contiguous runs within a single column."""
    rows.sort()
    sy, sz = hi[1]-lo[1]+1, hi[2]-lo[2]+1
    # Gap from previous end in XYZ order, length minus one, material, part, tier.
    # The full signed 16-bit Z axis needs a representable length of 65536.
    record = struct.Struct("<IHBBBB" if wide else "<IHBBB")
    data = bytearray(record.size * len(rows))
    end = used = depth = 0
    previous = None
    for x, y, z, length, m, p, t in rows:
        start = ((x-lo[0])*sy + y-lo[1])*sz + z-lo[2]
        if start < end:
            raise ValueError(f"格位重叠 {(x, y, z)}")
        if start == end and z != lo[2] and (m, p, t) == previous:
            depth += length
            struct.pack_into("<H", data, used-record.size+4, depth-1)
        else:
            if wide:
                record.pack_into(data, used, start-end, length-1, m & 255, p, t, m >> 8)
            else:
                record.pack_into(data, used, start-end, length-1, m, p, t)
            used += record.size
            depth = length
            previous = m, p, t
        end = start + length
    # Split each record into planes so repeated values land in the same deflate window.
    planes = (b"ZRN2" if wide else b"ZRN1") + b"".join(data[i:used:record.size] for i in range(record.size))
    return base64.b64encode(gzip.compress(planes, 6, mtime=0)).decode("ascii")
