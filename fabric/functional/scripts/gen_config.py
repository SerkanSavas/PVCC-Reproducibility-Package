"""Create a dedicated Fabric 2.5 configtx file. No change to sample files."""
import sys, pathlib, json
net=pathlib.Path(sys.argv[1]).resolve()
out=pathlib.Path(sys.argv[2]); out.mkdir(parents=True,exist_ok=True)
q=lambda x:json.dumps(str(x))
orddir=net/'organizations/ordererOrganizations/example.com'
s=f"""Organizations:
  - &OrdererOrg
    Name: OrdererOrg
    ID: OrdererMSP
    MSPDir: {q(orddir/'msp')}
    Policies:
      Readers: {{Type: Signature, Rule: "OR('OrdererMSP.member')"}}
      Writers: {{Type: Signature, Rule: "OR('OrdererMSP.member')"}}
      Admins: {{Type: Signature, Rule: "OR('OrdererMSP.admin')"}}
    OrdererEndpoints:
      - orderer.example.com:7050
"""
for n,port in [(1,7051),(2,9051),(3,11051)]:
    m=f'Org{n}MSP'
    s+=f"""  - &Org{n}
    Name: {m}
    ID: {m}
    MSPDir: {q(net/f'organizations/peerOrganizations/org{n}.example.com/msp')}
    Policies:
      Readers: {{Type: Signature, Rule: "OR('{m}.admin','{m}.peer','{m}.client')"}}
      Writers: {{Type: Signature, Rule: "OR('{m}.admin','{m}.client')"}}
      Admins: {{Type: Signature, Rule: "OR('{m}.admin')"}}
      Endorsement: {{Type: Signature, Rule: "OR('{m}.peer')"}}
    AnchorPeers:
      - Host: peer0.org{n}.example.com
        Port: {port}
"""
tls=q(orddir/'orderers/orderer.example.com/tls/server.crt')
s+=f"""Capabilities:
  Channel: &ChannelCapabilities
    V2_0: true
  Orderer: &OrdererCapabilities
    V2_0: true
  Application: &ApplicationCapabilities
    V2_0: true
Application: &ApplicationDefaults
  Organizations:
  Policies:
    Readers: {{Type: ImplicitMeta, Rule: "ANY Readers"}}
    Writers: {{Type: ImplicitMeta, Rule: "ANY Writers"}}
    Admins: {{Type: ImplicitMeta, Rule: "MAJORITY Admins"}}
    LifecycleEndorsement: {{Type: ImplicitMeta, Rule: "MAJORITY Endorsement"}}
    Endorsement: {{Type: ImplicitMeta, Rule: "MAJORITY Endorsement"}}
  Capabilities:
    <<: *ApplicationCapabilities
Orderer: &OrdererDefaults
  OrdererType: etcdraft
  Addresses:
    - orderer.example.com:7050
  EtcdRaft:
    Consenters:
      - Host: orderer.example.com
        Port: 7050
        ClientTLSCert: {tls}
        ServerTLSCert: {tls}
  BatchTimeout: 1s
  BatchSize:
    MaxMessageCount: 100
    AbsoluteMaxBytes: 10 MB
    PreferredMaxBytes: 2 MB
  Organizations:
  Policies:
    Readers: {{Type: ImplicitMeta, Rule: "ANY Readers"}}
    Writers: {{Type: ImplicitMeta, Rule: "ANY Writers"}}
    Admins: {{Type: ImplicitMeta, Rule: "MAJORITY Admins"}}
    BlockValidation: {{Type: ImplicitMeta, Rule: "ANY Writers"}}
  Capabilities:
    <<: *OrdererCapabilities
Channel: &ChannelDefaults
  Policies:
    Readers: {{Type: ImplicitMeta, Rule: "ANY Readers"}}
    Writers: {{Type: ImplicitMeta, Rule: "ANY Writers"}}
    Admins: {{Type: ImplicitMeta, Rule: "MAJORITY Admins"}}
  Capabilities:
    <<: *ChannelCapabilities
Profiles:
"""
for profile,orgs in [('PVCCMembership',[1,3]),('PVCCConstitution',[2,3]),('PVCCVoting',[1,2,3])]:
    s+=f"""  {profile}:
    <<: *ChannelDefaults
    Orderer:
      <<: *OrdererDefaults
      Organizations:
        - *OrdererOrg
    Application:
      <<: *ApplicationDefaults
      Organizations:
"""+''.join(f'        - *Org{n}\n' for n in orgs)
(out/'configtx.yaml').write_text(s)
print(out/'configtx.yaml')
