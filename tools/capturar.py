"""Grava 60 s de pacotes crus da Muse para conferir o decodificador do app.
Uso (no Terminal do Mac): python3 capturar.py      Precisa de: bleak"""
import asyncio, json, time
from pathlib import Path
from bleak import BleakClient, BleakScanner

B = "-4c4d-454d-96be-f03bac821358"
CTRL, DATA = "273e0001" + B, "273e0013" + B
OUT = Path(__file__).with_name("captura.json")
SEQ = [("v6", .5), ("s", .5), ("h", .5), ("p21", .8), ("dc001", .9), ("L1", .9), ("h", .8), ("p1035", .9), ("dc001", .9), ("L1", .9), ("d", .5)]

async def main():
    print("Procurando a Muse...")
    dev = await BleakScanner.find_device_by_filter(lambda d, a: bool(d.name and "muse" in d.name.lower()), timeout=20)
    if not dev:
        return print("Muse nao encontrada. Ela esta ligada e desconectada do app oficial?")
    rows = []
    async with BleakClient(dev, timeout=20) as c:
        await c.start_notify(CTRL, lambda *_: None)
        await c.start_notify(DATA, lambda _, d: rows.append([time.time(), bytes(d).hex()]))
        await asyncio.sleep(.5)
        for cmd, wait in SEQ:
            p = cmd.encode() + b"\n"
            await c.write_gatt_char(CTRL, bytes([len(p)]) + p, response=False)
            await asyncio.sleep(wait)
        print("Gravando 60 s. Fique parado, com a faixa na cabeca.")
        await asyncio.sleep(60)
        await c.write_gatt_char(CTRL, b"\x02h\n", response=False)
    OUT.write_text(json.dumps(rows))
    print(f"Pronto: {len(rows)} pacotes em {OUT}")

asyncio.run(main())
