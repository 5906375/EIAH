import sys,json,unittest,secrets
sys.dont_write_bytecode=True
from p2_env import safe_api_log

class SafeApiLogTests(unittest.TestCase):
    def test_body_headers_query_and_unknown_fields_are_withheld(self):
        private=secrets.token_urlsafe(40)
        line=json.dumps({'msg':'http.request.completed','httpMethod':'POST','path':'/api/auth/login?secret='+private,'body':{'password':private},'headers':{'authorization':private},'extra':private,'statusCode':401})
        output=safe_api_log(line,[])
        self.assertNotIn(private,output)
        value=json.loads(output)
        self.assertEqual(value['path'],'/api/auth/login')
        self.assertEqual(value['statusCode'],401)
        self.assertNotIn('body',value)
        self.assertNotIn('headers',value)

    def test_error_details_and_stacks_are_withheld(self):
        private=secrets.token_urlsafe(40)
        value=json.loads(safe_api_log(json.dumps({'msg':'api.unhandled_route_error','err':{'code':'P2002','message':private,'stack':private}}),[]))
        self.assertEqual(value['error_code'],'P2002')
        self.assertNotIn(private,json.dumps(value))

    def test_opaque_tokens_in_paths_are_redacted(self):
        token='tok_'+secrets.token_hex(24)
        output=safe_api_log(json.dumps({'msg':'http.request.completed','path':'/api/unknown/'+token}),[])
        self.assertNotIn(token,output)
        self.assertIn('REDACTED_TOKEN',output)

    def test_unstructured_output_is_not_logged(self):
        private=secrets.token_urlsafe(40)
        value=json.loads(safe_api_log(private,[]))
        self.assertEqual(value['msg'],'api.unstructured_output_suppressed')
        self.assertNotIn(private,json.dumps(value))

    def test_unknown_message_payload_is_not_copied(self):
        private=secrets.token_urlsafe(40)
        value=json.loads(safe_api_log(json.dumps({'msg':private,'traceId':private,'apiConsumers':{'runEventsOutbox':False,'private':private}}),[]))
        self.assertNotIn(private,json.dumps(value))
        self.assertEqual(value['apiConsumers'],{'runEventsOutbox':False})

if __name__=='__main__':unittest.main()
