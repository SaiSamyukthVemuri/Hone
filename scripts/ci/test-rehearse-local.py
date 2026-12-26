"""Offline negative cases and rehearsal ordering. No Docker or external connections."""
from pathlib import Path
import runpy
import unittest
from unittest.mock import Mock, patch

mod = runpy.run_path(str(Path(__file__).with_name('rehearse-local.py')))
plan, rehearse = mod['plan'], mod['rehearse']
steps = [(v, 'up'+v, 'down'+v) for v in mod['PROBES']]


class Guards(unittest.TestCase):
    def test_refuse_local(self):
        with patch.dict('os.environ', {}, clear=True), self.assertRaisesRegex(SystemExit, 'GITHUB_ACTIONS'):
            mod['main']()

    def test_missing_and_modified(self):
        pair = list(mod['PINS'])[:2]
        self.assertEqual(plan({}), [])
        with self.assertRaisesRegex(SystemExit, 'missing pair'):
            plan({pair[0]: b''})
        with self.assertRaisesRegex(SystemExit, 'changed SQL'):
            plan(dict.fromkeys(pair, b'wrong'))
        with self.assertRaisesRegex(SystemExit, 'collision'):
            plan(dict.fromkeys(pair+['migrations/0518_other.sql'], b'wrong'))

    def test_sequence_and_fingerprint(self):
        for result in ('original', 'drift'):
            sql = Mock(side_effect=['t', '', 'f', 't', 't', '', 'f', 't', '', 'f',
                                    '', 't', '', 't', '', 't'])
            fingerprint = Mock(side_effect=['original', result])
            if result == 'drift':
                with self.assertRaisesRegex(SystemExit, 'schema'):
                    rehearse(steps, sql, fingerprint)
            else:
                self.assertEqual(rehearse(steps, sql, fingerprint), result)
            self.assertEqual([a.args[0] for a in sql.call_args_list if not a.args[0].startswith('select')],
                             ['down0558', 'down0547', 'down0518', 'up0518', 'up0547', 'up0558'])

    def test_first_error_stops(self):
        sql = Mock(side_effect=['t', RuntimeError('refused')])
        with self.assertRaisesRegex(RuntimeError, 'refused'):
            rehearse(steps, sql, lambda: 'original')
        self.assertEqual(sql.call_count, 2)


if __name__ == '__main__':
    unittest.main()
